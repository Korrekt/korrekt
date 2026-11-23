import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createApp } from "../src/app";
import type { ApiDeps } from "../src/api/v3/helpers";
import { mintAccessToken } from "../src/auth/access-token";
import { TOKEN_SCOPES } from "../src/auth/scopes";
import type { EnrouteClient } from "../src/enroute/api/client";
import type { EnrouteRepository } from "../src/enroute/api/repository";
import { loadMigrations, migrate } from "../src/store/migrate";
import { EXPECTED_SCHEMA_VERSION } from "../src/store/schema";
import { sqliteDriver, type SqlDriver } from "../src/store/sql";
import { createSqlStore, type SqlStore } from "../src/store/sql-store";
import type { RepositoryMeta } from "../src/store/types";

// Divisible by both windows (3600 and 60), so a reset is exactly one window away.
const NOW = 1_699_999_200;

const dirs: string[] = [];
const closers: Array<() => void> = [];

afterEach(() => {
  for (const close of closers.splice(0)) close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function offline(): EnrouteClient {
  const repository: EnrouteRepository = {
    key: "acme/widgets",
    defaultBranch: "refs/heads/main",
    lastPush: NOW,
    objectFormat: "sha1",
  };
  const refuse = async (): Promise<never> => {
    throw new Error("the fake forge does not answer that");
  };
  return {
    async createRepository() {
      return repository;
    },
    async getRepository(key) {
      if (key !== repository.key) throw new Error(`no repository ${key}`);
      return repository;
    },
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
    close() {},
  };
}

interface Harness {
  app: ReturnType<typeof createApp>;
  store: SqlStore;
  driver: SqlDriver;
  clock: { now: number };
  token: string;
}

async function harness(): Promise<Harness> {
  const dir = mkdtempSync(join(tmpdir(), "korrekt-budget-"));
  dirs.push(dir);
  const driver = sqliteDriver();
  await migrate({
    driver,
    owner: "test",
    now: NOW,
    expectedVersion: EXPECTED_SCHEMA_VERSION,
    migrations: loadMigrations(),
    waitMs: 100,
  });
  const clock = { now: NOW };
  const store = await createSqlStore({
    driver,
    now: () => clock.now,
    expectedVersion: EXPECTED_SCHEMA_VERSION,
    dataDir: dir,
  });
  closers.push(() => store.close());

  const meta: RepositoryMeta = {
    id: "acme/widgets",
    key: "acme/widgets",
    description: "Widgets",
    private: false,
    archived: false,
    defaultBranch: "main",
    createdAt: NOW,
    updatedAt: NOW,
    createdBy: { sub: "user-1", login: "octocat" },
    version: 1,
  };
  await store.repositories.put(meta, 0);

  const deps: ApiDeps = {
    enroute: offline(),
    store,
    registry: {
      ready: () => true,
      has: (key) => key === "acme/widgets",
      keys: () => ["acme/widgets"],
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
    now: () => clock.now,
    tokens: store.tokens,
    usage: store.usage,
  };

  const app = createApp({
    hooksUrl: "http://app:3000/api/enroute/hooks",
    getHookPublicKey: () => undefined,
    now: () => clock.now,
    authorize: { tokenSecret: "test-secret" },
    api: { deps, apiHost: "api.github.localhost", publicUrl: "http://github.localhost" },
  });

  const minted = mintAccessToken({
    name: "budget probe",
    sub: "user-budget",
    login: "octocat",
    groups: ["korrekt:acme:admin"],
    scopes: [...TOKEN_SCOPES],
    now: NOW,
    expiresAt: NOW + 86_400,
  });
  await store.tokens.create(minted.record, minted.hash);

  return { app, store, driver, clock, token: minted.token };
}

const anonymous = (ip: string) => ({ headers: { "x-forwarded-for": ip } });
const authorized = (token: string) => ({ headers: { authorization: `Bearer ${token}` } });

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
