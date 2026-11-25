import type { MockIdentity } from "./identities";
import type { AuthCode } from "./types";

export const b64url = (bytes: Uint8Array): string =>
  btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");

export const b64urlJson = (value: unknown): string =>
  b64url(new TextEncoder().encode(JSON.stringify(value)));

export interface Signer {
  kid: string;
  publicJwk: Record<string, unknown>;
  issueTokens(
    identity: MockIdentity,
    nonce: string | undefined,
    includeRefresh: boolean,
  ): Promise<{ idToken: string; accessToken: string; refreshToken?: string }>;
}

export async function createSigner(input: {
  clientId: string;
  ttl: number;
  /** Read through a function: the issuer is only known once the server has a port. */
  issuer: () => string;
  onToken: (token: string) => void;
}): Promise<Signer> {
  // A key per boot: stable within a run, useless afterwards, which is exactly right for
  // something that never leaves the machine.
  const keys = await crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["sign", "verify"],
  );
  const publicJwk = (await crypto.subtle.exportKey("jwk", keys.publicKey)) as Record<
    string,
    unknown
  >;
  const kid = b64url(crypto.getRandomValues(new Uint8Array(6)));

  async function sign(claims: Record<string, unknown>): Promise<string> {
    const header = b64urlJson({ alg: "RS256", typ: "JWT", kid });
    const payload = b64urlJson(claims);
    const signature = await crypto.subtle.sign(
      "RSASSA-PKCS1-v1_5",
      keys.privateKey,
      new TextEncoder().encode(`${header}.${payload}`),
    );
    return `${header}.${payload}.${b64url(new Uint8Array(signature))}`;
  }

  async function issueTokens(
    identity: MockIdentity,
    nonce: string | undefined,
    includeRefresh: boolean,
  ): Promise<{ idToken: string; accessToken: string; refreshToken?: string }> {
    const now = Math.floor(Date.now() / 1000);
    const accessToken = b64url(crypto.getRandomValues(new Uint8Array(24)));
    const idToken = await sign({
      iss: input.issuer(),
      sub: identity.sub,
      aud: input.clientId,
      exp: now + input.ttl,
      iat: now,
      auth_time: now,
      ...(nonce ? { nonce } : {}),
      preferred_username: identity.login,
      ...(identity.name ? { name: identity.name } : {}),
      ...(identity.email ? { email: identity.email } : {}),
      ...(identity.email ? { email_verified: identity.emailVerified ?? true } : {}),
      groups: identity.groups,
    });
    input.onToken(idToken);
    return {
      idToken,
      accessToken,
      ...(includeRefresh ? { refreshToken: `rt-${crypto.randomUUID()}` } : {}),
    };
  }

  return { kid, publicJwk, issueTokens };
}

export function verifierMatches(code: AuthCode, verifier: string | undefined): boolean {
  if (!code.codeChallenge) return true;
  if (!verifier) return false;
  // S256 only: the client Korrekt sends always uses it, and a mock that accepts `plain`
  // would hide a regression.
  const digest = new Bun.CryptoHasher("sha256").update(verifier).digest();
  return b64url(new Uint8Array(digest)) === code.codeChallenge;
}
