import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";

import { ABSOLUTE_MAX_AGE, createSessionService } from "../src/auth/session";
import { createJsonlStore } from "../src/store/store";
import type { ApiDeps, ApiEnv } from "../src/api/v3/helpers";
import { createWeb } from "../src/web";

const NOW = 1_800_000_000;
const HOUR = 60 * 60;

const dirs: string[] = [];

afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

/**
 * The web app plus a real store and a clock the test moves. The clock has to be injected:
 * sliding renewal is a function of time, and reading the wall clock would make "not yet
 * half its life" impossible to test.
 */
function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "korrekt-session-"));
  dirs.push(dir);
  const store = createJsonlStore({ dataDir: dir, lock: false });
  let clock = NOW;

  const session = createSessionService({
    secret: "session-secret",
    publicUrl: "http://github.localhost",
    isRevoked: (jti) => store.revocations.has(jti),
  });

  const api = new Hono<ApiEnv>();
  api.get("/user/repos", (c) => c.json([]));
  api.get("/repositories", (c) => c.json([]));

  const web = createWeb({
    api,
    deps: { store } as unknown as ApiDeps,
    session,
    sessionSecret: "session-secret",
    tokenSecret: "token-secret",
    publicUrl: "http://github.localhost",
    now: () => clock,
  });

  return {
    store,
    session,
    web,
    advance(seconds: number) {
      clock += seconds;
      return clock;
    },
    at() {
      return clock;
    },
  };
}

function cookieToken(header: string): string {
  return header.split(";")[0] ?? "";
}

async function issue(session: ReturnType<typeof fixture>["session"]) {
  const token = await session.issue({ sub: "user-1", login: "octocat", groups: [] }, NOW);
  if (!token) throw new Error("the session service is not enabled");
  const claims = await session.verify(token, NOW);
  if (!claims) throw new Error("a freshly issued session must verify");
  return { token, claims };
}

describe("sliding session renewal", () => {
  test("replaces a cookie past half its life and refuses the old jti", async () => {
    const { store, session, web, advance } = fixture();
    const { token, claims } = await issue(session);
    expect(claims.exp).toBe(NOW + 8 * HOUR);
    expect(claims.signedInAt).toBe(NOW);

    // Just short of half is untouched; at half the next response rotates it.
    advance(4 * HOUR - 1);
    expect(session.shouldRenew(claims, NOW + 4 * HOUR - 1)).toBe(false);
    const untouched = await web.request("/repositories", {
      headers: { cookie: `korrekt_session=${token}` },
    });
    expect(untouched.headers.getSetCookie?.() ?? []).toHaveLength(0);
    expect(await store.revocations.list()).toHaveLength(0);

    advance(1);
    const response = await web.request("/repositories", {
      headers: { cookie: `korrekt_session=${token}` },
    });
    expect(response.status).toBe(200);

    const renewedCookie = (response.headers.getSetCookie?.() ?? []).find((cookie) =>
      cookie.startsWith("korrekt_session="),
    );
    expect(renewedCookie).toBeDefined();
    expect(renewedCookie).toContain(`Max-Age=${8 * HOUR}`);
    expect(renewedCookie).toContain("HttpOnly");
    expect(renewedCookie).toContain("SameSite=Lax");
    expect(renewedCookie).not.toContain("Secure");

    const nextToken = cookieToken(renewedCookie ?? "").slice("korrekt_session=".length);
    const renewed = await session.verify(nextToken, NOW + 4 * HOUR);
    if (!renewed) throw new Error("the refreshed cookie must verify");
    expect(renewed.jti).not.toBe(claims.jti);
    // A fresh window, and a life strictly longer than the cookie it replaced.
    expect(renewed.exp).toBe(NOW + 4 * HOUR + 8 * HOUR);
    expect(renewed.exp).toBeGreaterThan(claims.exp);
    expect(renewed.signedInAt).toBe(NOW);

    // The old copy is dead on the very next request, not when it would have expired.
    expect(await store.revocations.has(claims.jti)).toBe(true);
    expect(await session.verify(token, NOW + 4 * HOUR)).toBeUndefined();
    const stale = await web.request("/repositories", {
      headers: { cookie: `korrekt_session=${token}` },
    });
    expect(await stale.text()).toContain("Sign in");

    // "Sign out everywhere" still finds this browser: the new jti is the live record, and
    // the old one is closed rather than left looking active.
    const open = (await store.sessions.list()).filter((record) => record.endedAt === undefined);
    expect(open.map((record) => record.id)).toEqual([renewed.jti]);
    expect(open[0]?.createdAt).toBe(NOW);
  });

  test("leaves a cookie younger than the renewal fraction alone", async () => {
    const { store, session, web, advance } = fixture();
    const { token, claims } = await issue(session);

    advance(4 * HOUR - 1);
    expect(session.shouldRenew(claims, NOW + 4 * HOUR - 1)).toBe(false);

    const response = await web.request("/repositories", {
      headers: { cookie: `korrekt_session=${token}` },
    });
    expect(response.status).toBe(200);
    expect(response.headers.getSetCookie?.() ?? []).toHaveLength(0);
    expect(await store.revocations.list()).toHaveLength(0);
    expect(await store.sessions.list()).toHaveLength(0);
    // The same cookie is still the one in use.
    expect(await session.verify(token, NOW + 4 * HOUR - 1)).toBeDefined();
  });

  test("renewal never extends the absolute ceiling", async () => {
    const { session } = fixture();
    const { claims } = await issue(session);
    const ceiling = NOW + ABSOLUTE_MAX_AGE;

    let current = claims;
    let token = "";
    let at = NOW + 4 * HOUR;
    let renewals = 0;

    while (session.shouldRenew(current, at)) {
      const next = await session.renew(current, at);
      expect(next).toBeDefined();
      if (!next) break;
      expect(next.claims.exp).toBeLessThanOrEqual(ceiling);
      expect(next.claims.exp).toBeGreaterThan(current.exp);
      expect(next.claims.signedInAt).toBe(NOW);
      current = next.claims;
      token = next.token;
      at = current.iat + 4 * HOUR;
      renewals++;
    }

    // A month of working days rotates the cookie many times and still ends at the ceiling.
    expect(renewals).toBeGreaterThan(100);
    expect(current.exp).toBe(ceiling);
    expect(session.shouldRenew(current, ceiling - HOUR)).toBe(false);
    expect(await session.renew(current, ceiling)).toBeUndefined();
    expect(await session.verify(token, ceiling)).toBeUndefined();
  });

  test("signing out revokes the jti the browser held", async () => {
    const { store, session, web, advance } = fixture();
    const { token, claims } = await issue(session);
    await store.sessions.put(
      { id: claims.jti, version: 1, login: claims.login, createdAt: NOW, lastSeenAt: NOW },
      0,
    );

    advance(5 * HOUR);
    const response = await web.request("/logout", {
      method: "POST",
      headers: { cookie: `korrekt_session=${token}` },
      redirect: "manual",
    });
    expect(response.status).toBe(303);

    // The clear is the only session cookie: renewal must not append a fresh one.
    const cookies = (response.headers.getSetCookie?.() ?? []).filter((cookie) =>
      cookie.startsWith("korrekt_session="),
    );
    expect(cookies).toHaveLength(1);
    expect(cookies[0]).toContain("Max-Age=0");

    expect(await store.revocations.has(claims.jti)).toBe(true);
    expect(await session.verify(token, NOW + 5 * HOUR)).toBeUndefined();
    expect((await store.sessions.get(claims.jti))?.endedAt).toBe(NOW + 5 * HOUR);
  });
});
