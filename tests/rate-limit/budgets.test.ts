import { afterEach, describe, expect, test } from "bun:test";
import { mintAccessToken } from "../../src/auth/access-token";
import { TOKEN_SCOPES } from "../../src/auth/scopes";
import { NOW, cleanup, harness, anonymous, authorized } from "./fixtures";

afterEach(cleanup);

describe("real API budgets (0069)", () => {
  test("a successful response carries the caller's real counters", async () => {
    const { app } = await harness();
    const response = await app.request("/api/v3/repos/acme/widgets", anonymous("203.0.113.1"));
    expect(response.status).toBe(200);
    expect(response.headers.get("x-ratelimit-limit")).toBe("60");
    expect(response.headers.get("x-ratelimit-remaining")).toBe("59");
    expect(response.headers.get("x-ratelimit-used")).toBe("1");
    expect(response.headers.get("x-ratelimit-reset")).toBe(String(NOW + 3600));
    expect(response.headers.get("x-ratelimit-resource")).toBe("core");
  });

  test("a 401 is charged and still carries the budget headers", async () => {
    const { app } = await harness();
    const response = await app.request("/api/v3/user", anonymous("203.0.113.2"));
    expect(response.status).toBe(401);
    expect(response.headers.get("x-ratelimit-limit")).toBe("60");
    expect(response.headers.get("x-ratelimit-used")).toBe("1");
    expect(response.headers.get("x-ratelimit-remaining")).toBe("59");
  });

  test("the anonymous budget is 60 an hour, and a refusal does not move the counter", async () => {
    const { app, driver } = await harness();
    const ip = "203.0.113.3";
    for (let index = 0; index < 60; index += 1) {
      const response = await app.request("/api/v3/repos/acme/widgets", anonymous(ip));
      expect(response.status).toBe(200);
    }

    const refused = await app.request("/api/v3/repos/acme/widgets", anonymous(ip));
    expect(refused.status).toBe(429);
    expect(refused.headers.get("x-ratelimit-limit")).toBe("60");
    expect(refused.headers.get("x-ratelimit-remaining")).toBe("0");
    expect(refused.headers.get("x-ratelimit-used")).toBe("60");
    expect(refused.headers.get("retry-after")).toBe("3600");
    expect(((await refused.json()) as { message?: string }).message).toBe(
      "API rate limit exceeded",
    );

    // A flood of refusals must not write past the limit: the conditional upsert matches
    // no row once the budget is spent, so the stored count stays at the limit.
    const again = await app.request("/api/v3/repos/acme/widgets", anonymous(ip));
    expect(again.status).toBe(429);
    expect(again.headers.get("x-ratelimit-used")).toBe("60");
    const rows = await driver.query<{ used: number }>(
      "SELECT used FROM api_usage WHERE principal = ? AND resource = ?",
      [`ip:${ip}`, "core"],
    );
    expect(rows[0]?.used).toBe(60);
  });

  test("the window rolls over on the injected clock", async () => {
    const { app, clock } = await harness();
    const ip = "203.0.113.4";
    for (let index = 0; index < 60; index += 1) {
      expect((await app.request("/api/v3/repos/acme/widgets", anonymous(ip))).status).toBe(200);
    }
    expect((await app.request("/api/v3/repos/acme/widgets", anonymous(ip))).status).toBe(429);

    clock.now = NOW + 3600;
    const fresh = await app.request("/api/v3/repos/acme/widgets", anonymous(ip));
    expect(fresh.status).toBe(200);
    expect(fresh.headers.get("x-ratelimit-used")).toBe("1");
    expect(fresh.headers.get("x-ratelimit-remaining")).toBe("59");
    expect(fresh.headers.get("x-ratelimit-reset")).toBe(String(NOW + 7200));
  });

  test("two anonymous principals do not share a budget", async () => {
    const { app } = await harness();
    for (let index = 0; index < 60; index += 1) {
      await app.request("/api/v3/repos/acme/widgets", anonymous("203.0.113.5"));
    }
    expect((await app.request("/api/v3/repos/acme/widgets", anonymous("203.0.113.5"))).status).toBe(
      429,
    );
    const other = await app.request("/api/v3/repos/acme/widgets", anonymous("203.0.113.6"));
    expect(other.status).toBe(200);
    expect(other.headers.get("x-ratelimit-used")).toBe("1");
  });

  test("two tokens do not share a budget, and a token gets the authenticated limit", async () => {
    const { app, store, token } = await harness();
    const other = mintAccessToken({
      name: "second",
      sub: "user-other",
      login: "other",
      groups: ["korrekt:acme:admin"],
      scopes: [...TOKEN_SCOPES],
      now: NOW,
      expiresAt: NOW + 86_400,
    });
    await store.tokens.create(other.record, other.hash);

    for (let index = 0; index < 3; index += 1) {
      const response = await app.request("/api/v3/repos/acme/widgets", authorized(token));
      expect(response.status).toBe(200);
      expect(response.headers.get("x-ratelimit-limit")).toBe("5000");
      expect(response.headers.get("x-ratelimit-used")).toBe(String(index + 1));
    }
    const second = await app.request("/api/v3/repos/acme/widgets", authorized(other.token));
    expect(second.status).toBe(200);
    expect(second.headers.get("x-ratelimit-used")).toBe("1");
  });

  test("search has its own 30-a-minute bucket", async () => {
    const { app, clock, token } = await harness();
    const search = () => app.request("/api/v3/search/repositories?q=widgets", authorized(token));

    for (let index = 0; index < 30; index += 1) {
      const response = await search();
      expect(response.status).toBe(200);
      expect(response.headers.get("x-ratelimit-resource")).toBe("search");
      expect(response.headers.get("x-ratelimit-limit")).toBe("30");
    }
    const refused = await search();
    expect(refused.status).toBe(429);
    expect(refused.headers.get("x-ratelimit-resource")).toBe("search");
    expect(refused.headers.get("x-ratelimit-remaining")).toBe("0");
    expect(refused.headers.get("retry-after")).toBe("60");

    clock.now = NOW + 60;
    const fresh = await search();
    expect(fresh.status).toBe(200);
    expect(fresh.headers.get("x-ratelimit-used")).toBe("1");
  });

  test("GraphQL spends from its own bucket, not the REST one", async () => {
    const { app, token } = await harness();
    const query = async () =>
      app.request("/api/graphql", {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ query: "{ viewer { login } }" }),
      });

    const first = await query();
    expect(first.status).toBe(200);
    expect(first.headers.get("x-ratelimit-resource")).toBe("graphql");
    expect(first.headers.get("x-ratelimit-limit")).toBe("5000");
    expect(first.headers.get("x-ratelimit-used")).toBe("1");

    const report = await app.request("/api/v3/rate_limit", authorized(token));
    const body = (await report.json()) as {
      rate: { used: number; limit: number; resource: string };
      resources: Record<string, { used: number; limit: number }>;
    };
    // The only `core` request so far is this `/rate_limit`; GraphQL is separately 1.
    expect(body.rate.used).toBe(1);
    expect(body.rate.limit).toBe(5000);
    expect(body.resources.graphql?.used).toBe(1);
    expect(body.resources.search?.used).toBe(0);
    expect(body.resources.search?.limit).toBe(30);
  });
});
