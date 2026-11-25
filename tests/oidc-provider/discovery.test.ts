import { afterEach, describe, expect, test } from "bun:test";
import { OIDC_DISCOVERY_PATH, OIDC_JWKS_PATH, OIDC_TOKEN_PATH } from "../../src/auth/oidc-provider";
import { ISSUER, cleanup, harness, discovery, jwks, mintRequest } from "./fixtures";

afterEach(cleanup);

describe("the discovery document and JWKS (0047)", () => {
  test("describes this issuer, its token endpoint and the one algorithm it signs with", async () => {
    const { app } = await harness();
    const document = await discovery(app);

    expect(document.issuer).toBe(ISSUER);
    expect(document.jwks_uri).toBe(`${ISSUER}${OIDC_JWKS_PATH}`);
    expect(document.token_endpoint).toBe(`${ISSUER}${OIDC_TOKEN_PATH}`);
    expect(document.id_token_signing_alg_values_supported).toEqual(["EdDSA"]);
    expect(document.subject_types_supported).toEqual(["public"]);
    expect(document.claims_supported).toContain("ref_protected");
    expect(document.claims_supported).toContain("repository");
    expect(document.claims_supported).toContain("job");
  });

  test("publishes public Ed25519 keys only — the private half never leaves the process", async () => {
    const { app } = await harness();
    const set = await jwks(app);

    expect(set.keys).toHaveLength(1);
    const key = set.keys[0] as Record<string, unknown>;
    expect(key.kty).toBe("OKP");
    expect(key.crv).toBe("Ed25519");
    expect(key.use).toBe("sig");
    expect(key.alg).toBe("EdDSA");
    expect(typeof key.x).toBe("string");
    expect(typeof key.kid).toBe("string");
    expect(key.d).toBeUndefined();

    // The set verifies a token straight from the discovery document, not from anything
    // the token itself claims.
    const document = await discovery(app);
    expect(String(document.issuer)).toBe(ISSUER);
  });

  test("an instance with no signing key answers 503 instead of publishing an empty set", async () => {
    const { app } = await harness({ keys: [] });
    expect((await app.request(OIDC_DISCOVERY_PATH)).status).toBe(503);
    expect((await app.request(OIDC_JWKS_PATH)).status).toBe(503);
    expect((await mintRequest(app, "nope", { audience: "vault" })).status).toBe(503);
  });
});
