import { describe, expect, test } from "bun:test";

import {
  CAPABILITY_MAX_LIFETIME_SECONDS,
  capabilityActor,
  mintCapability,
  parseCapabilityActor,
} from "../../src/ci/capability";
import { runnerScopeOf } from "../../src/auth/runner";
import { mintToken, verifyToken } from "../../src/enroute/hooks/token";
import { NOW, OWN_REPO, SECRET, capability, claim } from "./fixtures";

// ── the token's shape ─────────────────────────────────────────────────────

describe("a CI capability is a normal token with restricted claims (0046)", () => {
  test("verifies through the same path and names exactly one job", async () => {
    const minted = capability();
    const result = await verifyToken(minted.token, SECRET, NOW);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.claims.capability).toEqual(claim());
    expect(result.claims.groups).toEqual([]);
    expect(result.claims.runner).toBeUndefined();
    expect(result.claims.login).toBe("octocat");
    expect(result.claims.jti).toBeDefined();
  });

  test("expires, and its lifetime is bounded even when asked for a month", async () => {
    const short = capability();
    expect(short.claims.exp).toBe(NOW + 300);
    expect((await verifyToken(short.token, SECRET, NOW + 301)).ok).toBe(false);

    const long = mintCapability({
      ...claim(),
      secret: SECRET,
      login: "octocat",
      now: NOW,
      lifetimeSeconds: 30 * 24 * 3600,
    });
    expect(long.claims.exp).toBe(NOW + CAPABILITY_MAX_LIFETIME_SECONDS);
    expect(
      (await verifyToken(long.token, SECRET, NOW + CAPABILITY_MAX_LIFETIME_SECONDS + 1)).ok,
    ).toBe(false);
  });

  test("a capability with a group claim is refused, not read as a person", async () => {
    const token = mintToken(
      {
        sub: capabilityActor(claim()),
        login: "octocat",
        // A capability that also carried a group would be a person's token with extra
        // steps, so `verifyToken` refuses the combination outright.
        groups: ["korrekt:acme:write"],
        capability: claim(),
        exp: NOW + 300,
        iat: NOW,
      },
      SECRET,
    );
    const result = await verifyToken(token, SECRET, NOW);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe("malformed claims");
  });

  test("the actor carries the facts and nothing else parses as one", () => {
    const actor = capabilityActor(claim());
    expect(parseCapabilityActor(actor)).toEqual(claim());
    expect(parseCapabilityActor("octocat")).toBeUndefined();
    expect(parseCapabilityActor(undefined)).toBeUndefined();
    expect(parseCapabilityActor(`${actor}x`)).toBeUndefined();
  });

  test("runnerScopeOf reads it as a scoped worker, not a person", () => {
    const scope = runnerScopeOf({ capability: claim() });
    expect(scope).toEqual({ kind: "runner", repo: OWN_REPO, capability: claim() });
    expect(runnerScopeOf({})).toEqual({ kind: "person" });
  });
});
