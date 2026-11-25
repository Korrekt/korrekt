import { afterEach, describe, expect, test } from "bun:test";
import { mintAccessToken } from "../../src/auth/access-token";
import { NOW, cleanup, harness, authorized } from "./fixtures";

afterEach(cleanup);

describe("real API budgets (0069)", () => {
  test("/rate_limit agrees with the headers on the same response", async () => {
    const { app, token } = await harness();
    const before = await app.request("/api/v3/user", authorized(token));
    expect(before.headers.get("x-ratelimit-used")).toBe("1");

    const report = await app.request("/api/v3/rate_limit", authorized(token));
    expect(report.status).toBe(200);
    expect(report.headers.get("x-ratelimit-used")).toBe("2");
    const body = (await report.json()) as {
      rate: { used: number; remaining: number; reset: number; limit: number; resource: string };
      resources: Record<string, unknown>;
    };
    expect(body.rate.used).toBe(2);
    expect(String(body.rate.used)).toBe(report.headers.get("x-ratelimit-used") ?? "");
    expect(body.rate.remaining).toBe(4998);
    expect(body.rate.reset).toBe(Number(report.headers.get("x-ratelimit-reset")));
    expect(body.rate.resource).toBe("core");
    expect(Object.keys(body.resources)).toEqual([
      "core",
      "search",
      "graphql",
      "integration_manifest",
      "source_import",
      "code_scanning_upload",
    ]);
    // The three GitHub keys this installation does not count separately are core-shaped,
    // so a client that reads them never sees a missing key.
    expect(body.resources.integration_manifest).toMatchObject({
      limit: 5000,
      used: body.rate.used,
      resource: "integration_manifest",
    });
  });

  test("a scope denial is a charged request and carries the budget headers", async () => {
    const { app, store } = await harness();
    const narrow = mintAccessToken({
      name: "narrow",
      sub: "user-narrow",
      login: "narrow",
      groups: ["korrekt:acme:admin"],
      scopes: ["repo"],
      now: NOW,
      expiresAt: NOW + 86_400,
    });
    await store.tokens.create(narrow.record, narrow.hash);

    const response = await app.request("/api/v3/user", authorized(narrow.token));
    expect(response.status).toBe(403);
    expect(response.headers.get("x-oauth-scopes")).toBe("repo");
    expect(response.headers.get("x-accepted-oauth-scopes")).toBe("user");
    expect(response.headers.get("x-ratelimit-limit")).toBe("5000");
    expect(response.headers.get("x-ratelimit-used")).toBe("1");
  });
});
