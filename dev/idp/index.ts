#!/usr/bin/env bun
/**
 * A development identity provider (D3, D37-adjacent dev tooling).
 *
 * The OIDC tests stub `fetch`, which proves the verifier but never the flow: a redirect, a
 * form post, a code exchange, a logout that must come back to the right page. This is a
 * real — small — OpenID Provider so the whole round trip can run, in-process in a test and
 * on a port for a developer.
 *
 * It is a development tool. It signs with a key generated at boot, keeps everything in
 * memory, and authenticates nobody. Never run it anywhere but loopback.
 *
 *     bun run idp
 *     KORREKT_OIDC_ISSUER=http://127.0.0.1:8899 KORREKT_OIDC_CLIENT_ID=korrekt \
 *       bun run dev
 *
 * Redirect targets are allowlisted to loopback and `.localhost`; for a dev host outside
 * that, such as a LAN address, set `IDP_ALLOWED_HOSTS` to a comma-separated list.
 */

import { startMockIdp } from "./mock-idp";

export { DEFAULT_IDENTITIES, type MockIdentity } from "./identities";
export { startMockIdp } from "./mock-idp";
export type { MockIdp, MockIdpOptions } from "./types";

const DEFAULT_PORT = 8899;

if (import.meta.main) {
  const port = Number(process.env.IDP_PORT ?? DEFAULT_PORT);
  const idp = await startMockIdp({
    port,
    ...(process.env.IDP_ISSUER ? { issuer: process.env.IDP_ISSUER } : {}),
    ...(process.env.IDP_CLIENT_ID ? { clientId: process.env.IDP_CLIENT_ID } : {}),
    ...(process.env.IDP_CLIENT_SECRET ? { clientSecret: process.env.IDP_CLIENT_SECRET } : {}),
  });
  console.log(`dev identity provider: ${idp.url} (issuer ${idp.issuer}, client ${idp.clientId})`);
  console.log("identities: octocat, dana, nobody (no groups), unverified");
}
