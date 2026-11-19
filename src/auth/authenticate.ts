import { verifyToken, type TokenClaims } from "../enroute/hooks/token";
import { credentialFromAuthorization } from "./credentials";
import { claimsFromSession, type SessionService } from "./session";

export type AuthResult =
  | { ok: true; claims: TokenClaims }
  | { ok: false; reason: string };

export interface AuthenticateOptions {
  tokenSecret: string | undefined;
  now: number;
  /** Revoked `jti`s (D24). */
  isRevoked?: (jti: string) => boolean;
  /** Browser sessions, accepted alongside a token. */
  session?: SessionService;
}

/**
 * Authenticate an API request with an access token.
 *
 * Session cookies are added here with the OIDC flow; Git and `gh` always use a
 * token, so this is the one path they share.
 */
export async function authenticate(
  headers: Headers,
  options: AuthenticateOptions,
): Promise<AuthResult> {
  const credential = credentialFromAuthorization(headers.get("authorization"));

  if (credential) {
    if (!options.tokenSecret) {
      return { ok: false, reason: "no token secret configured" };
    }

    const result = verifyToken(credential, options.tokenSecret, options.now, {
      isRevoked: options.isRevoked,
    });

    return result.ok ? result : { ok: false, reason: result.reason };
  }

  if (options.session?.enabled) {
    const session = await options.session.fromRequest(headers, options.now);
    if (session) return { ok: true, claims: claimsFromSession(session) };
  }

  return { ok: false, reason: "no credential" };
}
