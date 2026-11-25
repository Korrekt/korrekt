import { afterEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { mintAccessToken } from "../../src/auth/access-token";
import { TOKEN_SCOPES } from "../../src/auth/scopes";
import { NOW, cleanup, harness } from "./fixtures";

afterEach(cleanup);

describe("personal access token scopes (0069)", () => {
  test("an empty scope list is a pre-0069 row and keeps the full vocabulary", async () => {
    const { app, store } = await harness([...TOKEN_SCOPES]);
    const empty = mintAccessToken({
      name: "empty",
      sub: "user-empty",
      login: "empty",
      groups: ["korrekt:acme:admin"],
      scopes: [],
      now: NOW,
      expiresAt: NOW + 3600,
    });
    await store.tokens.create(empty.record, empty.hash);
    const response = await app.request("/api/v3/user", {
      headers: { authorization: `Bearer ${empty.token}` },
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("x-oauth-scopes")).toBe(TOKEN_SCOPES.join(", "));
  });

  test("a token narrowed to repo after 0069 stays narrow", async () => {
    const { app, store } = await harness([...TOKEN_SCOPES]);
    const narrow = mintAccessToken({
      name: "narrow",
      sub: "user-narrow",
      login: "narrow",
      groups: ["korrekt:acme:admin"],
      scopes: ["repo"],
      now: NOW,
      expiresAt: NOW + 3600,
    });
    await store.tokens.create(narrow.record, narrow.hash);
    const call = (path: string, init: RequestInit = {}) =>
      app.request(path, {
        ...init,
        headers: {
          authorization: `Bearer ${narrow.token}`,
          ...(init.headers as Record<string, string> | undefined),
        },
      });

    for (const path of [
      "/api/v3/user",
      "/api/v3/repos/acme/widgets/hooks",
      "/api/v3/repos/acme/widgets/actions/workflows/999/dispatches",
    ]) {
      const response = await call(
        path,
        path.endsWith("dispatches")
          ? { method: "POST", body: "{}", headers: { "content-type": "application/json" } }
          : {},
      );
      expect(response.status).toBe(403);
      expect(response.headers.get("x-oauth-scopes")).toBe("repo");
    }
  });
});
