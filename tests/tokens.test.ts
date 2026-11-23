import { afterEach, describe, expect, test } from "bun:test";

import { createApp } from "../src/app";
import type { ApiDeps } from "../src/api/v3/helpers";

import {
  ACCESS_TOKEN_SCOPES,
  LEGACY_USER_TOKEN_REASON,
  hashAccessToken,
  mintAccessToken,
  verifyAccessToken,
  type MintedAccessToken,
} from "../src/auth/access-token";
import { authenticate } from "../src/auth/authenticate";
import { mintRunnerToken } from "../src/auth/runner";
import { createSessionService } from "../src/auth/session";
import { mintCapability } from "../src/ci/capability";
import type { EnrouteClient } from "../src/enroute/api/client";
import { mintToken } from "../src/enroute/hooks/token";
import { migrate, loadMigrations } from "../src/store/migrate";
import { EXPECTED_SCHEMA_VERSION } from "../src/store/schema";
import { sqliteDriver } from "../src/store/sql";
import { createSqlStore, type SqlStore } from "../src/store/sql-store";
import type { TokenRegistry } from "../src/store/types";

const SECRET = "token-registry-secret";
// Two hundred seconds into a five-minute bucket, so an advance of 120 seconds stays in it.
const NOW = 1_700_000_000;

const closers: Array<() => void> = [];

afterEach(() => {
  for (const close of closers.splice(0)) close();
});

interface Harness {
  store: SqlStore;
  driver: ReturnType<typeof sqliteDriver>;
  /** The store's clock, injectable so last-used buckets are testable. */
  clock: { now: number };
}

async function harness(): Promise<Harness> {
  const driver = sqliteDriver();
  const clock = { now: NOW };
  await migrate({
    driver,
    owner: "test",
    now: NOW,
    expectedVersion: EXPECTED_SCHEMA_VERSION,
    migrations: loadMigrations(),
    waitMs: 100,
  });
  const store = await createSqlStore({
    driver,
    now: () => clock.now,
    expectedVersion: EXPECTED_SCHEMA_VERSION,
  });
  closers.push(() => store.close());
  return { store, driver, clock };
}

function mint(overrides: { expiresAt?: number } = {}): MintedAccessToken {
  return mintAccessToken({
    name: "laptop",
    sub: "user-1",
    login: "octocat",
    groups: ["korrekt:acme:write"],
    scopes: ACCESS_TOKEN_SCOPES,
    now: NOW,
    expiresAt: overrides.expiresAt ?? NOW + 3600,
  });
}

async function create(store: SqlStore, minted: MintedAccessToken): Promise<void> {
  await store.tokens.create(minted.record, minted.hash);
}

function bearer(token: string): Headers {
  return new Headers({ authorization: `Bearer ${token}` });
}

describe("opaque personal access tokens (0067)", () => {
  test("a minted token authenticates a request, and the store holds only its hash", async () => {
    const { store, driver } = await harness();
    const minted = mint();
    await create(store, minted);

    const result = await authenticate(bearer(minted.token), {
      tokenSecret: SECRET,
      now: NOW,
      tokens: store.tokens,
    });

    expect(result).toEqual({
      ok: true,
      credential: "token",
      scopes: ACCESS_TOKEN_SCOPES,
      claims: {
        sub: "user-1",
        login: "octocat",
        groups: ["korrekt:acme:write"],
        exp: NOW + 3600,
        iat: NOW,
        jti: minted.record.id,
      },
    });

    // The plaintext is not derivable: every stored column is the hash or a fact about the
    // token, and the hash is what verification looks up.
    const rows = await driver.query<Record<string, unknown>>("SELECT * FROM access_tokens");
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(rows)).not.toContain(minted.token);
    expect(rows[0]?.token_hash).toBe(hashAccessToken(minted.token));
    expect(minted.hash).not.toBe(minted.token);
    expect(minted.hash).toMatch(/^[0-9a-f]{64}$/);

    // The record shape has no field a secret could hide in either.
    const [record] = await store.tokens.listFor("user-1");
    expect(record).toMatchObject(minted.record);
    expect(Object.keys(record ?? {})).not.toContain("hash");
  });

  test("an expired token is refused", async () => {
    const { store } = await harness();
    const minted = mint({ expiresAt: NOW - 1 });
    await create(store, minted);

    const result = await authenticate(bearer(minted.token), {
      tokenSecret: SECRET,
      now: NOW,
      tokens: store.tokens,
    });

    expect(result).toEqual({ ok: false, reason: "token expired" });
  });

  test("a revoked token is refused, and a second revoke is harmless", async () => {
    const { store } = await harness();
    const minted = mint();
    await create(store, minted);

    const revoked = await store.tokens.revoke(minted.record.id, NOW);
    expect(revoked?.revokedAt).toBe(NOW);
    expect(revoked?.version).toBe(2);

    expect(
      await authenticate(bearer(minted.token), {
        tokenSecret: SECRET,
        now: NOW,
        tokens: store.tokens,
      }),
    ).toEqual({ ok: false, reason: "token revoked" });

    // Nothing changes and nothing throws; the page says "already revoked".
    expect(await store.tokens.revoke(minted.record.id, NOW + 60)).toBeUndefined();
    expect((await store.tokens.get(minted.record.id))?.version).toBe(2);
  });

  test("a legacy signed user claim is refused, while runner and capability claims verify", async () => {
    const { store } = await harness();
    const options = { tokenSecret: SECRET, now: NOW, registry: store.tokens };

    const legacy = mintToken(
      { sub: "user-1", login: "octocat", groups: [], exp: NOW + 600 },
      SECRET,
    );
    expect(await verifyAccessToken(legacy, options)).toEqual({
      ok: false,
      reason: LEGACY_USER_TOKEN_REASON,
    });

    const runner = mintRunnerToken({ secret: SECRET, repo: "acme/widgets", now: NOW });
    const runnerResult = await verifyAccessToken(runner.token, options);
    expect(runnerResult.ok).toBe(true);
    if (runnerResult.ok) expect(runnerResult.claims.runner).toEqual({ repo: "acme/widgets" });

    const capability = mintCapability({
      secret: SECRET,
      now: NOW,
      login: "octocat",
      repo: "acme/widgets",
      sha: "a".repeat(40),
      ref: "refs/heads/main",
      refProtected: true,
      pipeline: "run-1",
      pipelineNumber: 1,
      job: "job-1",
      jobName: "build",
    });
    const capabilityResult = await verifyAccessToken(capability.token, options);
    expect(capabilityResult.ok).toBe(true);
    if (capabilityResult.ok) {
      expect(capabilityResult.claims.capability?.job).toBe("job-1");
    }
  });

  test("last used is written at most once per five-minute bucket", async () => {
    const { store, clock } = await harness();
    const minted = mint();
    await create(store, minted);

    const use = async () =>
      authenticate(bearer(minted.token), {
        tokenSecret: SECRET,
        now: clock.now,
        tokens: store.tokens,
      });
    const lastUsed = async () => (await store.tokens.get(minted.record.id))?.lastUsedAt;

    expect(await use()).toMatchObject({ ok: true });
    expect(await lastUsed()).toBe(NOW);

    // Same bucket (it runs to NOW + 100): a second request must not write, or every API
    // read costs a write.
    clock.now = NOW + 60;
    expect(await use()).toMatchObject({ ok: true });
    expect(await lastUsed()).toBe(NOW);

    // The next bucket records the newer use.
    clock.now = NOW + 180;
    expect(await use()).toMatchObject({ ok: true });
    expect(await lastUsed()).toBe(NOW + 180);
  });

  test("a failed last-used write does not fail the request", async () => {
    const { store } = await harness();
    const minted = mint();
    await create(store, minted);

    const broken: TokenRegistry = {
      ...store.tokens,
      async touch() {
        throw new Error("the store is down");
      },
    };

    expect(
      await verifyAccessToken(minted.token, { tokenSecret: SECRET, now: NOW, registry: broken }),
    ).toMatchObject({ ok: true });
  });
});

function offline(): EnrouteClient {
  const refuse = async (): Promise<never> => {
    throw new Error("no forge in this test");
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

async function web() {
  const driver = sqliteDriver();
  await migrate({
    driver,
    owner: "test",
    now: NOW,
    expectedVersion: EXPECTED_SCHEMA_VERSION,
    migrations: loadMigrations(),
    waitMs: 100,
  });
  const store: SqlStore = await createSqlStore({
    driver,
    now: () => NOW,
    expectedVersion: EXPECTED_SCHEMA_VERSION,
  });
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
    tokens: store.tokens,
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
    authorize: { tokenSecret: "test-secret", tokens: store.tokens },
    api: { deps, apiHost: "api.github.localhost", publicUrl: "http://github.localhost" },
    web: {
      deps,
      session,
      sessionSecret: "session-secret",
      devLogin: true,
      tokenSecret: "test-secret",
      publicUrl: "http://github.localhost",
      now: () => NOW,
    },
  });
  closers.push(() => store.close());

  const login = await app.request("/login", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      login: "octocat",
      sub: "user-1",
      groups: "korrekt:acme:write",
    }).toString(),
    redirect: "manual",
  });
  const cookie = (login.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
  return { app, cookie, store };
}

describe("the Access tokens page", () => {
  test("create, list, then revoke", async () => {
    const { app, cookie, store } = await web();
    const page = await app.request("/settings/tokens", { headers: { cookie } });
    expect(page.status).toBe(200);
    expect(await page.text()).toContain("Active tokens");

    const created = await app.request("/settings/tokens", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ name: "laptop", days: "30" }).toString(),
    });
    expect(created.status).toBe(200);
    const html = await created.text();
    expect(html).toContain("Your new token");
    const token = /k1_[A-Za-z0-9_-]+/.exec(html)?.[0];
    expect(token).toBeTruthy();
    expect(html).toContain("laptop");

    const listed = await app.request("/settings/tokens", { headers: { cookie } });
    const listHtml = await listed.text();
    expect(listHtml).toContain("laptop");
    expect(listHtml).not.toContain(token ?? "no-token");

    const id = (await store.tokens.listFor("user-1"))[0]?.id ?? "";

    // The row action is a quiet link; the confirmation is the framework's page, and the
    // button that does it is the solid one.
    const confirm = await app.request(`/settings/tokens/${id}/revoke`, { headers: { cookie } });
    expect(confirm.status).toBe(200);
    const confirmHtml = await confirm.text();
    expect(confirmHtml).toContain("Revoke token &quot;laptop&quot;");
    expect(confirmHtml).toContain('class="btn btn--danger"');
    expect(confirmHtml).toContain('name="confirm" value="1"');

    // A token id that is not the caller's answers like one that does not exist.
    const foreign = await app.request("/settings/tokens/someone-elses/revoke", {
      headers: { cookie },
    });
    expect(foreign.status).toBe(404);

    const revoked = await app.request("/settings/tokens/revoke", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ id, confirm: "1" }).toString(),
      redirect: "manual",
    });
    expect(revoked.status).toBe(303);
    expect(revoked.headers.get("location")).toContain("status=revoked");
    expect((await store.tokens.get(id))?.revokedAt).toBe(NOW);

    const again = await app.request("/settings/tokens/revoke", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ id, confirm: "1" }).toString(),
      redirect: "manual",
    });
    expect(again.status).toBe(303);
    expect(again.headers.get("location")).toContain("status=already");
  });
});
