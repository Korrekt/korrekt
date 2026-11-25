import { afterEach, describe, expect, test } from "bun:test";
import {
  ACCESS_TOKEN_SCOPES,
  LEGACY_USER_TOKEN_REASON,
  hashAccessToken,
  verifyAccessToken,
} from "../../src/auth/access-token";
import { authenticate } from "../../src/auth/authenticate";
import { mintRunnerToken } from "../../src/auth/runner";
import { mintCapability } from "../../src/ci/capability";
import { mintToken } from "../../src/enroute/hooks/token";
import type { TokenRegistry } from "../../src/store/types";
import { SECRET, NOW, cleanup, harness, mint, create, bearer } from "./fixtures";

afterEach(cleanup);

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
