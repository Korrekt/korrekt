import { afterEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { mintAccessToken } from "../../src/auth/access-token";
import { LEGACY_TOKEN_SCOPES, TOKEN_SCOPES } from "../../src/auth/scopes";
import { NOW, cleanup, harness, PROBES } from "./fixtures";

afterEach(cleanup);

describe("personal access token scopes (0069)", () => {
  for (const scope of TOKEN_SCOPES) {
    test(`a token with only ${scope} allows its own route and no other`, async () => {
      for (const probe of PROBES) {
        const { request } = await harness([scope]);
        const response = await request(probe.path, {
          method: probe.method ?? "GET",
          ...(probe.body
            ? { headers: { "content-type": "application/json" }, body: probe.body }
            : {}),
        });

        if (probe.scope === scope) {
          expect(response.status).toBe(probe.allowedStatus);
          expect(response.headers.get("x-oauth-scopes")).toBe(scope);
          expect(response.headers.get("x-accepted-oauth-scopes")).toBe(probe.scope);
          continue;
        }

        expect(response.status).toBe(403);
        expect(response.headers.get("x-oauth-scopes")).toBe(scope);
        expect(response.headers.get("x-accepted-oauth-scopes")).toBe(probe.scope);
        const body = (await response.json()) as { message?: string };
        expect(body.message).toBe("Resource not accessible by personal access token");
        // A scope refusal is a real request: it still says how much budget is left.
        expect(response.headers.get("x-ratelimit-limit")).toBe("5000");
        expect(response.headers.get("x-ratelimit-resource")).toBe("core");
      }
    });
  }

  test("a session is the account and is not limited by a token's scopes", async () => {
    const { app, sessionCookie } = await harness(["user"]);
    // `repo` would be required of a token, and this session does not carry a token at all.
    const response = await app.request("/api/v3/repos/acme/widgets", {
      headers: { cookie: sessionCookie },
    });
    expect(response.status).toBe(200);
    // GitHub does not describe a session with an OAuth scope header, and neither do we.
    expect(response.headers.get("x-oauth-scopes")).toBeNull();
    expect(response.headers.get("x-accepted-oauth-scopes")).toBe("repo");
  });

  test("a token's scope list is reported exactly, not the ceiling", async () => {
    const { request } = await harness(["read:org"]);
    const response = await request("/api/v3/user/orgs");
    expect(response.status).toBe(200);
    expect(response.headers.get("x-oauth-scopes")).toBe("read:org");
  });

  test("a pre-0069 token is treated as carrying the full vocabulary", async () => {
    const { app, store } = await harness([...TOKEN_SCOPES]);
    const legacy = mintAccessToken({
      name: "pre-0069",
      sub: "user-legacy",
      login: "legacy",
      groups: ["korrekt:acme:admin"],
      scopes: [...LEGACY_TOKEN_SCOPES],
      now: NOW,
      expiresAt: NOW + 3600,
    });
    await store.tokens.create(legacy.record, legacy.hash);
    const call = (path: string, init: RequestInit = {}) =>
      app.request(path, {
        ...init,
        headers: {
          authorization: `Bearer ${legacy.token}`,
          ...(init.headers as Record<string, string> | undefined),
        },
      });

    const user = await call("/api/v3/user");
    expect(user.status).toBe(200);
    // The header reports the effective set. Showing the four stored names would
    // under-report what the token can do, and `gh auth status` reads this header.
    expect(user.headers.get("x-oauth-scopes")).toBe(TOKEN_SCOPES.join(", "));

    const hooks = await call("/api/v3/repos/acme/widgets/hooks");
    expect(hooks.status).toBe(200);
    expect(hooks.headers.get("x-oauth-scopes")).toBe(TOKEN_SCOPES.join(", "));

    const dispatch = await call("/api/v3/repos/acme/widgets/actions/workflows/999/dispatches", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    // Past the scope gate: the fake workflow id is the handler's 404, not a 403.
    expect(dispatch.status).toBe(404);
  });
});
