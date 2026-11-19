import { verifyToken, type TokenClaims } from "../enroute/hooks/token";
import { credentialFromAuthorization } from "./credentials";

export type AuthResult =
  | { ok: true; claims: TokenClaims }
  | { ok: false; reason: string };

export interface AuthenticateOptions {
  tokenSecret: string | undefined;
  now: number;
  /** Revoked `jti`s (D24). */
  isRevoked?: (jti: string) => boolean;
}

/**
 * Authenticate an API request with an access token.
 *
 * Session cookies are added here with the OIDC flow; Git and `gh` always use a
 * token, so this is the one path they share.
 */
export function authenticate(
  headers: Headers,
  options: AuthenticateOptions,
): AuthResult {
  if (!options.tokenSecret) {
    return { ok: false, reason: "no token secret configured" };
  }

  const credential = credentialFromAuthorization(headers.get("authorization"));
  if (!credential) return { ok: false, reason: "no credential" };

  const result = verifyToken(credential, options.tokenSecret, options.now, {
    isRevoked: options.isRevoked,
  });

  return result.ok ? result : { ok: false, reason: result.reason };
}
