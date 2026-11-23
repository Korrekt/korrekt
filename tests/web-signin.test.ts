import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createApp } from "../src/app";
import type { ApiDeps } from "../src/api/v3/helpers";
import { createSessionService } from "../src/auth/session";
import type { EnrouteClient } from "../src/enroute/api/client";
import { attachIdentity } from "../src/identity/registry";
import { createIdentityService } from "../src/identity/service";
import { createMemoryIdentityStore } from "../src/identity/store";
import { createJsonlStore } from "../src/store/store";

const NOW = 1_700_000_000;

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function offline(): EnrouteClient {
  const refuse = async (): Promise<never> => {
    throw new Error("the forge is not needed for sign-in");
  };
  return {
    createRepository: refuse,
    getRepository: refuse,
    listRepositories: refuse,
    listAllRepositories: refuse,
    deleteRepository: refuse,
    listRefs: refuse,
    updateRefs: refuse,
    isAncestor: refuse,
    getObject: refuse,
    listTree: refuse,
    listCommits: refuse,
    diffCommit: refuse,
    findMergeBases: refuse,
    createCommit: refuse,
    close: () => {},
  };
}

async function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "korrekt-web-signin-"));
  dirs.push(dir);
  const store = createJsonlStore({ dataDir: dir, lock: false });
  await store.users.put(
    {
      id: "octocat",
      version: 1,
      login: "octocat",
      email: "octo@example.com",
      updatedAt: NOW,
    },
    0,
  );

  const identity = createIdentityService({
    store,
    identity: createMemoryIdentityStore(),
    now: () => NOW,
    publicUrl: "http://github.localhost",
  });
  attachIdentity(store, identity);

  const deps: ApiDeps = {
    enroute: offline(),
    store,
    registry: {
      ready: () => true,
      has: () => false,
      keys: () => [],
      refresh: async () => {},
      start: () => {},
      stop: () => {},
      noteCreated: () => {},
      noteDeleted: () => {},
      lastError: () => undefined,
    },
    publicUrl: "http://github.localhost",
    apiBaseUrl: "http://api.github.localhost",
    ghesVersion: "3.13.0",
    tokenSecret: "test-secret",
    now: () => NOW,
  };

  const session = createSessionService({
    secret: "session-secret",
    publicUrl: "http://github.localhost",
    isRevoked: (jti) => store.revocations.has(jti),
  });
  deps.session = session;

  const app = createApp({
    hooksUrl: "http://app:3000/api/enroute/hooks",
    getHookPublicKey: () => undefined,
    now: () => NOW,
    authorize: { tokenSecret: "test-secret" },
    api: {
      deps,
      apiHost: "api.github.localhost",
      publicUrl: "http://github.localhost",
    },
    web: {
      deps,
      session,
      sessionSecret: "session-secret",
      tokenSecret: "test-secret",
      publicUrl: "http://github.localhost",
      now: () => NOW,
    },
  });

  return { app, identity, store };
}

function form(body: Record<string, string>) {
  return {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(body).toString(),
  };
}

describe("signing in without a password", () => {
  test("the page offers a passkey and a one-time code, and nothing else", async () => {
    const { app } = await fixture();
    const page = await (await app.request("/login")).text();
    expect(page).toContain("Use a passkey");
    expect(page).toContain('name="code"');
    expect(page).toContain('action="/login/code"');
    // Emailed credentials are gone (0074), and with them the development form.
    expect(page).not.toContain("Email me a code");
    expect(page).not.toContain("Recover my account");
    expect(page).not.toContain("Development sign-in");
    expect(page).toContain("Cancel and return");
  });

  test("the development sign-in route is gone", async () => {
    const { app } = await fixture();
    const response = await app.request("/login", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ login: "octocat" }).toString(),
    });
    expect(response.status).toBe(404);
    expect(response.headers.getSetCookie?.() ?? []).toEqual([]);
  });

  test("the right one-time code signs you in, once", async () => {
    const { app, identity } = await fixture();
    const minted = await identity.mintSignInCode({
      login: "octocat",
      actor: { sub: "user-1", login: "octocat" },
    });

    const wrong = await app.request(
      "/login/code",
      form({ login: "octocat", code: "0000-0000-0000-0000" }),
    );
    expect(wrong.headers.getSetCookie?.() ?? []).toEqual([]);
    expect(await wrong.text()).toContain("wrong, has expired, or was already used");

    const right = await app.request("/login/code", form({ login: "octocat", code: minted.code }));
    expect(right.status).toBe(303);
    const cookies = right.headers.getSetCookie?.() ?? [];
    expect(cookies.some((cookie) => cookie.startsWith("korrekt_session="))).toBe(true);

    const replay = await app.request("/login/code", form({ login: "octocat", code: minted.code }));
    expect(replay.headers.getSetCookie?.() ?? []).toEqual([]);
  });

  test("the passkey ceremony is reachable from the browser, and answers JSON", async () => {
    const { app } = await fixture();
    const response = await app.request("/login/passkey/options", form({}));
    expect(response.status).toBe(200);
    const body = (await response.json()) as { challengeId?: string; options?: unknown };
    expect(typeof body.challengeId).toBe("string");
    expect(body.options).toBeDefined();
  });
});
