/** Personal access tokens (0067): the record, and the registry that keeps their hash. */

import type { Versioned } from "./core";

/**
 * One personal access token (0067). The secret is deliberately absent: the registry keeps
 * only its hash, in a column the record shape cannot carry, so a record that travels
 * through the API or a page cannot leak a credential by accident.
 *
 * `name` is the label the person typed. It is not a display name and never becomes one in
 * the claims the token verifies to.
 */
export interface AccessTokenRecord extends Versioned {
  name: string;
  sub: string;
  login: string;
  groups: string[];
  /** What the token was minted for. The REST and Git surfaces enforce this list (0069). */
  scopes: string[];
  createdAt: number;
  /** Unix seconds. There is no "never expires": a row that outlives its creator is a debt. */
  expiresAt: number;
  lastUsedAt?: number;
  revokedAt?: number;
}

/**
 * The token registry (0067).
 *
 * A dedicated interface rather than a `Collection` because two of its operations are not
 * record reads or writes: lookup by hash, which is the one query every request runs, and a
 * rate-limited last-used stamp that must not rewrite the row it touches.
 */
export interface TokenRegistry {
  /** Stores the hash; the record shape never carries it. */
  create(record: AccessTokenRecord, hash: string): Promise<AccessTokenRecord>;
  get(id: string): Promise<AccessTokenRecord | undefined>;
  /** The verification lookup. Strong: a revoked token must not authenticate on a lagging read. */
  findByHash(hash: string): Promise<AccessTokenRecord | undefined>;
  /** The tokens one subject holds, newest first. Indexed by `sub`, so the page is not a scan. */
  listFor(sub: string): Promise<AccessTokenRecord[]>;
  /** Returns undefined when the row was already revoked; a second revoke is harmless. */
  revoke(id: string, at: number): Promise<AccessTokenRecord | undefined>;
  /** At most one write per five-minute bucket, and never fatal to the request. */
  touch(id: string, at: number): Promise<void>;
}
