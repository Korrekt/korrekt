/**
 * Access tokens: opaque registry credentials for people, signed claims for machines (0067).
 *
 * A personal access token is a random string the store knows only as a hash, so it can be
 * listed, revoked one at a time and asked when it was last used. A runner credential and a
 * CI job's capability stay signed claims (D43, 0046): they are minted and spent by a process
 * in seconds, nothing needs to list them, and verifying one costs an HMAC rather than a
 * round trip to the leader.
 *
 * The two cannot be confused: `k1_` is opaque, `k1.` is signed.
 *
 * The scope list on a row is enforced by REST, GraphQL and the Git authorize hook (0069).
 */

import { verifyToken, type TokenClaims, type TokenResult } from "../enroute/hooks/token";
import type { AccessTokenRecord, TokenRegistry } from "../store/types";
import { ACCESS_TOKEN_SCOPES, effectiveTokenScopes } from "./scopes";

export { ACCESS_TOKEN_SCOPES };

export const OPAQUE_TOKEN_PREFIX = "k1_";

/** 256 bits of randomness. Long enough that a guess is not a threat at any request rate. */
const OPAQUE_TOKEN_BYTES = 32;

/** `k1_` plus 43 base64url characters. A longer header is not one of ours. */
const MAX_OPAQUE_TOKEN_LENGTH = 256;

/**
 * What a `k1.` claim that is neither a runner nor a capability is now: a token from before
 * the registry. It still verifies, and that is the problem — it cannot be revoked, listed
 * or attributed. Answering with what to do is the difference between a cryptic 401 and a
 * person who re-mints.
 */
export const LEGACY_USER_TOKEN_REASON = "this token predates the registry; mint a new one";

export interface MintAccessTokenInput {
  /** The label the person typed. Never a display name in the claims. */
  name: string;
  sub: string;
  login: string;
  groups: string[];
  scopes: string[];
  /** Unix seconds. */
  expiresAt: number;
  now: number;
}

export interface MintedAccessToken {
  /** Shown once. Only its hash reaches the store. */
  token: string;
  hash: string;
  record: AccessTokenRecord;
}

function base64url(bytes: Uint8Array): string {
  return bytes.toBase64().replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** SHA-256 of the whole token string. Hex, so a row is readable in a database shell. */
export function hashAccessToken(token: string): string {
  return new Bun.CryptoHasher("sha256").update(token).digest("hex");
}

export function mintAccessToken(input: MintAccessTokenInput): MintedAccessToken {
  const token =
    OPAQUE_TOKEN_PREFIX + base64url(crypto.getRandomValues(new Uint8Array(OPAQUE_TOKEN_BYTES)));
  return {
    token,
    hash: hashAccessToken(token),
    record: {
      id: crypto.randomUUID(),
      version: 1,
      name: input.name,
      sub: input.sub,
      login: input.login,
      groups: input.groups,
      scopes: input.scopes,
      createdAt: input.now,
      expiresAt: input.expiresAt,
    },
  };
}

export interface VerifyAccessTokenOptions {
  /** `KORREKT_TOKEN_SECRET`. Used only by the signed path; opaque tokens do not involve it. */
  tokenSecret: string | undefined;
  /** Absent on a deployment with no registry, where an opaque token cannot be checked. */
  registry?: TokenRegistry;
  now: number;
  /** Revoked `jti`s for signed machine credentials (D24). */
  isRevoked?: (jti: string) => boolean | Promise<boolean>;
}

function claimsOf(record: AccessTokenRecord): TokenClaims {
  return {
    sub: record.sub,
    login: record.login,
    groups: record.groups,
    exp: record.expiresAt,
    iat: record.createdAt,
    jti: record.id,
  };
}

/**
 * Verify either kind of token.
 *
 * Every caller that serves people and machines asks here, so the legacy refusal exists in
 * one place: a signed user claim reaching any route is refused with the same words.
 */
export async function verifyAccessToken(
  token: string,
  options: VerifyAccessTokenOptions,
): Promise<TokenResult> {
  if (token.startsWith(OPAQUE_TOKEN_PREFIX)) return verifyOpaque(token, options);

  if (!token.startsWith("k1.")) return { ok: false, reason: "malformed token" };

  if (!options.tokenSecret) return { ok: false, reason: "no token secret configured" };

  const result = await verifyToken(token, options.tokenSecret, options.now, {
    isRevoked: options.isRevoked,
  });
  if (!result.ok) return result;

  // A runner credential or a job capability is a machine credential and keeps the signed
  // path (D43, 0046).
  if (result.claims.runner || result.claims.capability) return result;

  // Anything else signed for a person is a pre-registry token (0067). A store with no
  // registry is the hook-only/test shape: there is nowhere for a token row to live, so the
  // signed path is the only credential it has and it keeps working. Every deployment that
  // serves people has one, and there the old token is refused with what to do about it.
  if (!options.registry) return result;

  return { ok: false, reason: LEGACY_USER_TOKEN_REASON };
}

async function verifyOpaque(
  token: string,
  options: VerifyAccessTokenOptions,
): Promise<TokenResult> {
  // Bounded before hashing: an unauthenticated caller does not get to choose how much work
  // the leader does for a string that cannot be one of ours.
  if (token.length > MAX_OPAQUE_TOKEN_LENGTH) return { ok: false, reason: "malformed token" };
  if (!options.registry) return { ok: false, reason: "no token registry configured" };

  const record = await options.registry.findByHash(hashAccessToken(token));
  if (!record) return { ok: false, reason: "token not recognised" };
  if (record.revokedAt !== undefined) return { ok: false, reason: "token revoked" };
  if (record.expiresAt <= options.now) return { ok: false, reason: "token expired" };

  // Best effort by contract: a credential is valid whether or not we managed to note the
  // use, so a registry that throws here must not turn a good token into a 401.
  try {
    await options.registry.touch(record.id, options.now);
  } catch {
    // Nothing to do and nothing to tell the caller; the next use tries again.
  }

  // The scope list travels with the verified credential, not in the claims: a signed
  // machine token has no scopes, and putting them in `TokenClaims` would let a route
  // forget that distinction (0069). Normalise here so every consumer — enforcement, the
  // Git authorize hook and `X-OAuth-Scopes` — sees the same effective set.
  return { ok: true, claims: claimsOf(record), scopes: effectiveTokenScopes(record.scopes) };
}
