/**
 * The signing keys (0047): PKCS#8 PEM in, a `kid` per key and a public JWK out.
 *
 * A `kid` is the RFC 7638 thumbprint of the public key, so it changes when the key
 * changes and a verifier can select the right entry without guessing from `alg`.
 */

import { b64urlEncode } from "../jwt";

interface SigningKey {
  kid: string;
  privateKey: CryptoKey;
  publicJwk: Record<string, unknown>;
}

export const encoder = new TextEncoder();

function pemToBytes(pem: string): Uint8Array {
  const body = pem
    .replace(/-----BEGIN [^-]+-----/g, "")
    .replace(/-----END [^-]+-----/g, "")
    .replace(/\s+/g, "");
  if (body === "") throw new Error("the signing key is empty");
  return Uint8Array.fromBase64(body);
}

/** RFC 7638: the thumbprint of an OKP public key is over `{crv,kty,x}` with no others. */
async function thumbprint(jwk: Record<string, unknown>): Promise<string> {
  const canonical = JSON.stringify({ crv: jwk.crv, kty: jwk.kty, x: jwk.x });
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(canonical));
  return b64urlEncode(new Uint8Array(digest));
}

export async function loadKeys(pems: string[]): Promise<SigningKey[]> {
  const keys: SigningKey[] = [];
  const seen = new Set<string>();

  for (const pem of pems) {
    if (pem.trim() === "") continue;
    const privateKey = await crypto.subtle.importKey(
      "pkcs8" as never,
      pemToBytes(pem) as never,
      { name: "Ed25519" } as never,
      true,
      ["sign"] as never,
    );
    const exported = (await crypto.subtle.exportKey("jwk", privateKey)) as Record<string, unknown>;
    if (exported.kty !== "OKP" || exported.crv !== "Ed25519" || typeof exported.x !== "string") {
      throw new Error("the OIDC signing key is not an Ed25519 key");
    }
    const kid = await thumbprint(exported);
    if (seen.has(kid)) continue;
    seen.add(kid);
    keys.push({
      kid,
      privateKey,
      // Only the public members go into the JWKS; `d` never leaves this process.
      publicJwk: {
        kty: "OKP",
        crv: "Ed25519",
        x: exported.x,
        use: "sig",
        alg: "EdDSA",
        kid,
      },
    });
  }

  return keys;
}
