import { describe, expect, test } from "bun:test";

import { verifyToken } from "../../src/enroute/hooks/token";
import { NOW, OWN_REPO, SECRET, personToken, runnerToken } from "./fixtures";

describe("what a worker can tell about its own credential (D43)", () => {
  test("a runner token is recognisable, so the worker knows it has one repository", async () => {
    const { looksLikeRunnerToken } = await import("../../src/auth/runner");

    expect(looksLikeRunnerToken(runnerToken())).toBe(true);
    expect(looksLikeRunnerToken(personToken())).toBe(false);
    for (const junk of ["", "k1", "k1.???", "not-a-token.!!!"]) {
      expect(looksLikeRunnerToken(junk)).toBe(false);
    }
  });

  test("the dev fallback mints a scoped credential, never an admin one", async () => {
    const { mintRunnerToken, RUNNER_TOKEN_MAX_LIFETIME_SECONDS } =
      await import("../../src/auth/runner");

    const minted = mintRunnerToken({
      secret: SECRET,
      repo: OWN_REPO,
      now: NOW,
      lifetimeSeconds: RUNNER_TOKEN_MAX_LIFETIME_SECONDS * 10,
      jti: "jti-fixed",
    });

    const verified = await verifyToken(minted.token, SECRET, NOW);
    expect(verified.ok).toBe(true);
    if (!verified.ok) return;
    expect(verified.claims.runner).toEqual({ repo: OWN_REPO });
    expect(verified.claims.groups).toEqual([]);
    expect(verified.claims.jti).toBe("jti-fixed");
    // Capped, so a hand-set lifetime cannot mint a credential that outlives the policy.
    expect(verified.claims.exp).toBe(NOW + RUNNER_TOKEN_MAX_LIFETIME_SECONDS);
  });

  test("a claim that is not a repository key cannot be minted at all", async () => {
    const { mintRunnerToken } = await import("../../src/auth/runner");

    for (const repo of ["", "widgets", "acme/widgets/extra", "../etc", "."]) {
      expect(() => mintRunnerToken({ secret: SECRET, repo, now: NOW })).toThrow();
    }
  });
});
