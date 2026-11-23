import type { TokenClaims } from "../enroute/hooks/token";
import type { TokenRegistry } from "../store/types";
import { OPAQUE_TOKEN_PREFIX, verifyAccessToken } from "./access-token";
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

/**
 * How the caller proved itself (0069). A personal access token is limited by its scopes;
 * a browser session is the account and is not. Machine credentials carry their own claim
 * instead of a scope list, and anonymous callers have no identity to narrow.
 */
export type CredentialKind = "token" | "session" | "machine" | "anonymous";

export type AuthResult =
  | { ok: true; claims: TokenClaims; credential: CredentialKind; scopes?: string[] }
  | { ok: false; reason: string };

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
    const result = await verifyAccessToken(credential, {
      tokenSecret: options.tokenSecret,
      ...(options.tokens ? { registry: options.tokens } : {}),
      now: options.now,
      isRevoked: options.isRevoked,
    });
    if (!result.ok) return result;

    // The prefix, not the result, says which kind verified: a registry lookup is the only
    // path that returns scopes, and a signed claim is a machine credential (0067, D43).
    if (credential.startsWith(OPAQUE_TOKEN_PREFIX)) {
      return {
        ok: true,
        claims: result.claims,
        credential: "token",
        scopes: result.scopes ?? [],
      };
    }
    return { ok: true, claims: result.claims, credential: "machine" };
  }

  if (options.session?.enabled) {
    const session = await options.session.fromRequest(headers, options.now);
    if (session) {
      return { ok: true, claims: claimsFromSession(session), credential: "session" };
    }
  }

  return { ok: false, reason: "no credential" };
}
