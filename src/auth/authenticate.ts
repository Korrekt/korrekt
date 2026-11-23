import type { TokenClaims } from "../enroute/hooks/token";
import type { TokenRegistry } from "../store/types";
import { verifyAccessToken } from "./access-token";
import { credentialFromAuthorization } from "./credentials";
import { claimsFromSession, type SessionService } from "./session";

/**
 * The identity of a caller who presented nothing. Public repositories are
 * readable without a credential (D31), and `login` stays empty so nothing can
 * mistake this for a person: it owns no issues, stars nothing, and cannot write.
 */
export const ANONYMOUS_CLAIMS: TokenClaims = {
  sub: "anonymous",
  login: "",
  groups: [],
  exp: 0,
};

export type AuthResult = { ok: true; claims: TokenClaims } | { ok: false; reason: string };

export interface AuthenticateOptions {
  /** `KORREKT_TOKEN_SECRET`, used by signed machine credentials only (0067). */
  tokenSecret: string | undefined;
  now: number;
  /** Revoked `jti`s (D24). */
  isRevoked?: (jti: string) => boolean | Promise<boolean>;
  /** Personal access tokens (0067). Absent where only signed credentials are expected. */
  tokens?: TokenRegistry;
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
    // No early secret check: an opaque token (0067) is verified against the registry and
    // never uses the signing secret, so rotating that secret cannot sign anybody out.
    return verifyAccessToken(credential, {
      tokenSecret: options.tokenSecret,
      ...(options.tokens ? { registry: options.tokens } : {}),
      now: options.now,
      isRevoked: options.isRevoked,
    });
  }

  if (options.session?.enabled) {
    const session = await options.session.fromRequest(headers, options.now);
    if (session) return { ok: true, claims: claimsFromSession(session) };
  }

  return { ok: false, reason: "no credential" };
}
