import { describe, expect, test } from "bun:test";

import { mintToken, verifyToken } from "../src/enroute/hooks/token";

const SECRET = "test-secret";
const NOW = 1_700_000_000;

const CLAIMS = {
  sub: "user-8471",
  login: "dana",
  groups: ["korrekt:acme:write"],
  exp: NOW + 60,
};

describe("verifyToken", () => {
  test("a minted token verifies and round-trips its claims", async () => {
    const token = mintToken(CLAIMS, SECRET);

    expect(await verifyToken(token, SECRET, NOW)).toEqual({ ok: true, claims: CLAIMS });
  });

  test("a payload swapped for another token's payload is refused", async () => {
    // The attack: keep a signature you have, rewrite what it covers.
    const mine = mintToken(CLAIMS, SECRET);
    const richer = mintToken(
      { ...CLAIMS, groups: ["korrekt:acme:write", "korrekt:globex:write"] },
      SECRET,
    );

    const [, richerPayload] = richer.split(".");
    const [version, , signature] = mine.split(".");
    const forged = `${version}.${richerPayload}.${signature}`;

    const result = await verifyToken(forged, SECRET, NOW);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe("signature mismatch");
  });

  test("a token signed with another secret is refused", async () => {
    const token = mintToken(CLAIMS, "some-other-secret");

    const result = await verifyToken(token, SECRET, NOW);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe("signature mismatch");
  });

  test("an expired token is refused", async () => {
    const token = mintToken({ ...CLAIMS, exp: NOW - 1 }, SECRET);

    const result = await verifyToken(token, SECRET, NOW);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe("token expired");
  });

  test("an expiry boundary is exclusive", async () => {
    const token = mintToken({ ...CLAIMS, exp: NOW }, SECRET);
    expect((await verifyToken(token, SECRET, NOW)).ok).toBe(false);
  });

  test("malformed tokens are refused rather than thrown", async () => {
    for (const token of ["", "k1", "k1.only-two", "k2.a.b", "k1.!!!.???"]) {
      expect((await verifyToken(token, SECRET, NOW)).ok).toBe(false);
    }
  });

  test("a valid signature over unusable claims is refused", async () => {
    // Correctly signed, but `sub` is empty — a claim shape we do not accept.
    const token = mintToken({ ...CLAIMS, sub: "" }, SECRET);

    const result = await verifyToken(token, SECRET, NOW);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe("malformed claims");
  });
});
