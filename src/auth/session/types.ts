/**
 * The browser session cookie (D3).
 *
 * A compact JWE with `dir` + `A256GCM`: the payload is encrypted, not merely
 * signed, so a group list cannot be read or edited by the browser. The key is
 * derived from `KORREKT_SESSION_SECRET`; there is no session table.
 */

export interface SessionClaims {
  sub: string;
  login: string;
  name?: string;
  email?: string;
  groups: string[];
  /**
   * When this browser first signed in. Carried inside the token, not in the store, so a
   * renewal cannot extend the absolute lifetime (D3: the cookie *is* the session).
   */
  signedInAt: number;
  /**
   * The session's own identifier, in the same space as an access token's `jti` (D24), so
   * "sign out everywhere" is the revocation list rather than a second mechanism.
   */
  jti: string;
  iat: number;
  exp: number;
}

export interface SessionService {
  readonly enabled: boolean;
  issue(
    claims: Omit<SessionClaims, "iat" | "exp" | "jti" | "signedInAt"> & {
      jti?: string;
      signedInAt?: number;
    },
    now: number,
    maxAgeSeconds?: number,
  ): Promise<string | undefined>;
  verify(token: string, now: number): Promise<SessionClaims | undefined>;
  fromRequest(headers: Headers, now: number): Promise<SessionClaims | undefined>;
  /** True once the session is past half its life and still short of the absolute ceiling. */
  shouldRenew(claims: SessionClaims, now: number): boolean;
  /**
   * Re-issue a live session with a fresh `jti` and expiry. The caller revokes the old `jti`
   * and records the new one, so "sign out everywhere" still sees this browser.
   */
  renew(
    claims: SessionClaims,
    now: number,
  ): Promise<{ token: string; claims: SessionClaims } | undefined>;
  cookie(token: string, maxAgeSeconds?: number): string;
  clearCookie(): string;
}
