/**
 * Korrekt as an OIDC identity provider for CI jobs (0047).
 *
 * A job needs to authenticate to a vault, a cloud provider or another service. The
 * alternative to OIDC is one long-lived secret per service, stored somewhere and rotated by
 * hand. Instead Korrekt publishes discovery and a JWKS, and mints a token for one job with
 * an audience the job chooses and claims a policy can bind to: repository, ref, whether
 * that ref was protected, commit, environment and the job.
 *
 * Anyone who can read the JWKS verifies a token offline, which is the point: the relying
 * party needs no call back to Korrekt. Build provenance attestations are deferred (0047);
 * nothing here depends on them.
 *
 * ## Signing key and rotation
 *
 * The key comes from `KORREKT_OIDC_SIGNING_KEY` (PKCS#8 PEM, Ed25519). Only the *first*
 * key in `signingKeys` signs; every key in the list is published in the JWKS. That is the
 * whole rotation procedure:
 *
 *   1. Generate a new key and set `KORREKT_OIDC_SIGNING_KEY` to it, leaving the old one in
 *      `KORREKT_OIDC_SIGNING_KEY_PREVIOUS`. Deploy. `signingKeys` is `[new, old]`, so new
 *      tokens carry the new `kid` and the old `kid` is still verifiable.
 *   2. Wait at least the maximum token lifetime (`MAX_JOB_TOKEN_TTL_SECONDS`, one hour). A
 *      verifier that cached the JWKS now has both keys and every token minted under the old
 *      key has expired.
 *   3. Remove the previous key and deploy again.
 *
 * **Never remove a key before step 2.** A relying party that fetched the JWKS while only
 * the new key was published cannot verify the old tokens, and an offline verifier has no
 * way to discover that it should retry.
 */

export { createOidcProvider, jobSubject } from "./provider";
export { registerOidcRoutes } from "./routes";
export { DEFAULT_JOB_TOKEN_TTL_SECONDS, MAX_JOB_TOKEN_TTL_SECONDS } from "./types";
export { OIDC_DISCOVERY_PATH, OIDC_JWKS_PATH, OIDC_TOKEN_PATH } from "./types";
export type { MintedJobToken, OidcProvider, OidcProviderOptions } from "./types";
