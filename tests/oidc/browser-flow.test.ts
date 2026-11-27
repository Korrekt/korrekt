import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { createSessionService } from "../../src/auth/session";
import type { ApiDeps, ApiEnv } from "../../src/api/v3/helpers";
import { createJsonlStore } from "../../src/store/store";
import { createWeb } from "../../src/web";
import { NOW, setNextNonce, startServer, stopServer, oidc } from "./fixtures";

beforeAll(startServer);
afterAll(stopServer);

describe("oidc browser flow", () => {
  test("signs in through the provider and issues a session", async () => {
    const session = createSessionService({
      secret: "session-secret",
      publicUrl: "http://github.localhost",
    });
    const api = new Hono<ApiEnv>();
    api.get("/user", (c) => c.json({ login: "octocat" }));
    api.get("/user/repos", (c) => c.json([]));

    // A sign-in writes a session and an audit record; with audit fail-closed (0038), a
    // fixture without a store is not a valid deployment and now fails loudly.
    const dataDir = mkdtempSync(join(tmpdir(), "korrekt-oidc-"));
    const store = createJsonlStore({ dataDir, lock: false });
    const web = createWeb({
      api,
      deps: { store } as unknown as ApiDeps,
      session,
      sessionSecret: "session-secret",
      oidc: oidc(),
      tokenSecret: "token-secret",
      publicUrl: "http://github.localhost",
      now: () => NOW,
    });

    const login = await web.request("/login?sso=1");
    expect(login.status).toBe(302);
    const location = new URL(login.headers.get("location") ?? "");
    const state = location.searchParams.get("state") ?? "";
    setNextNonce(location.searchParams.get("nonce") ?? "");

    const stateCookie = (login.headers.getSetCookie?.() ?? [])
      .find((cookie) => cookie.startsWith("korrekt_oidc_state="))
      ?.split(";")[0];
    expect(stateCookie).toBeDefined();

    const callback = await web.request(
      `/login/callback?code=good-code&state=${encodeURIComponent(state)}`,
      { headers: { cookie: stateCookie ?? "" } },
    );
    expect(callback.status).toBe(303);
    expect(callback.headers.get("location")).toBe("/");

    const cookies = callback.headers.getSetCookie?.() ?? [];
    const sessionCookie = cookies
      .find((cookie) => cookie.startsWith("korrekt_session="))
      ?.split(";")[0];
    expect(sessionCookie).toBeDefined();

    const home = await web.request("/repositories", { headers: { cookie: sessionCookie ?? "" } });
    expect(home.status).toBe(200);
    const body = await home.text();
    expect(body).toContain("octocat");
    expect(body).toContain("Repositories");
  });

  test("a state mismatch does not exchange the code", async () => {
    const session = createSessionService({ secret: "s", publicUrl: "http://github.localhost" });
    const web = createWeb({
      api: new Hono<ApiEnv>(),
      deps: {} as ApiDeps,
      session,
      sessionSecret: "s",
      oidc: oidc(),
      tokenSecret: "t",
      publicUrl: "http://github.localhost",
      now: () => NOW,
    });

    const login = await web.request("/login?sso=1");
    const stateCookie = (login.headers.getSetCookie?.() ?? [])
      .find((cookie) => cookie.startsWith("korrekt_oidc_state="))
      ?.split(";")[0];
    const callback = await web.request("/login/callback?code=good-code&state=wrong", {
      headers: { cookie: stateCookie ?? "" },
    });
    expect(callback.status).toBe(400);
    expect(await callback.text()).toContain("state did not match");
  });

  test("a cancelled round trip says so, and still offers a way home", async () => {
    const session = createSessionService({ secret: "s", publicUrl: "http://github.localhost" });
    const web = createWeb({
      api: new Hono<ApiEnv>(),
      deps: {} as ApiDeps,
      session,
      sessionSecret: "s",
      oidc: oidc(),
      tokenSecret: "t",
      publicUrl: "http://github.localhost",
      now: () => NOW,
    });

    const callback = await web.request("/login/callback?error=access_denied");
    expect(callback.status).toBe(400);
    const body = await callback.text();
    // Cancel on the provider's consent screen is the person's decision, not a refusal.
    expect(body).toContain("Sign-in was cancelled");
    expect(body).not.toContain("refused sign-in");
    expect(body).toContain('aria-label="Leave sign-in"');
  });
});
