import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { b64urlEncode, verifyJwt, type JwkSet } from "../../src/auth/jwt";
import {
  NOW,
  CLIENT_ID,
  enc,
  keys,
  publicJwk,
  issuer,
  sign,
  startServer,
  stopServer,
} from "./fixtures";

beforeAll(startServer);
afterAll(stopServer);

describe("jwt verification", () => {
  test("accepts a correctly signed token and returns its claims", async () => {
    const token = await sign({
      iss: issuer,
      aud: CLIENT_ID,
      sub: "user-42",
      exp: NOW + 60,
      iat: NOW,
      nonce: "n",
    });
    const result = await verifyJwt(token, {
      issuer,
      audience: CLIENT_ID,
      jwks: { keys: [publicJwk] },
      now: NOW,
      nonce: "n",
    });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.claims.sub).toBe("user-42");
  });

  test("rejects a changed body, wrong audience, expiry and nonce", async () => {
    const valid = await sign({
      iss: issuer,
      aud: CLIENT_ID,
      sub: "user-42",
      exp: NOW + 60,
      iat: NOW,
      nonce: "n",
    });
    const [head, , signature] = valid.split(".");
    const tampered = `${head}.${b64urlEncode(enc.encode(JSON.stringify({ iss: issuer, aud: CLIENT_ID, sub: "admin", exp: NOW + 60 })))}.${signature}`;

    const base = { issuer, audience: CLIENT_ID, jwks: { keys: [publicJwk] }, now: NOW };
    expect((await verifyJwt(tampered, base)).ok).toBe(false);
    expect(
      (
        await verifyJwt(
          await sign({ iss: issuer, aud: "other", sub: "u", exp: NOW + 60, nonce: "n" }),
          base,
        )
      ).ok,
    ).toBe(false);
    expect(
      (
        await verifyJwt(
          await sign({ iss: issuer, aud: CLIENT_ID, sub: "u", exp: NOW - 1, nonce: "n" }),
          base,
        )
      ).ok,
    ).toBe(false);
    expect((await verifyJwt(valid, { ...base, nonce: "different" })).ok).toBe(false);
  });

  test("refuses unsigned and shared-secret algorithms", async () => {
    const claims = b64urlEncode(enc.encode(JSON.stringify({ iss: issuer, aud: CLIENT_ID })));
    const none = `${b64urlEncode(enc.encode(JSON.stringify({ alg: "none" })))}.${claims}.`;
    const hs = `${b64urlEncode(enc.encode(JSON.stringify({ alg: "HS256" })))}.${claims}.${b64urlEncode(enc.encode("x"))}`;
    const base = { issuer, audience: CLIENT_ID, jwks: { keys: [publicJwk] }, now: NOW };
    expect((await verifyJwt(none, base)).ok).toBe(false);
    expect((await verifyJwt(hs, base)).ok).toBe(false);
  });

  test("refuses a key id that is not in the set", async () => {
    const token = await sign(
      { iss: issuer, aud: CLIENT_ID, sub: "u", exp: NOW + 60 },
      { kid: "other" },
    );
    const result = await verifyJwt(token, {
      issuer,
      audience: CLIENT_ID,
      jwks: { keys: [publicJwk] } satisfies JwkSet,
      now: NOW,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe("no matching key");
  });
});
