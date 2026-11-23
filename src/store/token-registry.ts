/**
 * The personal access token registry (0067), on its own table.
 *
 * Every read here is strong: a token decides identity, so a follower that has not yet
 * applied a revocation must not answer for it (0007).
 */

import { ConflictError } from "./jsonl";
import type { SqlDriver } from "./sql";
import type { AccessTokenRecord, TokenRegistry } from "./types";

interface TokenRow {
  id: string;
  token_hash: string;
  name: string;
  sub: string;
  login: string;
  groups: string;
  scopes: string;
  version: number;
  created_at: number;
  expires_at: number;
  last_used_at: number | null;
  revoked_at: number | null;
}

/**
 * Last use is coarse on purpose. A write on every authenticated request would put a Raft
 * round trip on every read of a private repository (0007); five minutes is the resolution
 * a "last used" column can honestly display.
 */
export const LAST_USED_BUCKET_SECONDS = 5 * 60;

function jsonList(value: string): string[] {
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed)
      ? parsed.filter((entry): entry is string => typeof entry === "string")
      : [];
  } catch {
    return [];
  }
}

function token(row: TokenRow): AccessTokenRecord {
  return {
    id: row.id,
    version: Number(row.version),
    name: row.name,
    sub: row.sub,
    login: row.login,
    groups: jsonList(row.groups),
    scopes: jsonList(row.scopes),
    createdAt: Number(row.created_at),
    expiresAt: Number(row.expires_at),
    ...(row.last_used_at === null || row.last_used_at === undefined
      ? {}
      : { lastUsedAt: Number(row.last_used_at) }),
    ...(row.revoked_at === null || row.revoked_at === undefined
      ? {}
      : { revokedAt: Number(row.revoked_at) }),
  };
}

const COLUMNS =
  "id, token_hash, name, sub, login, groups, scopes, version, created_at, expires_at, last_used_at, revoked_at";

export function createTokenRegistry(driver: SqlDriver): TokenRegistry {
  async function get(id: string): Promise<AccessTokenRecord | undefined> {
    const rows = await driver.query<TokenRow>(
      `SELECT ${COLUMNS} FROM access_tokens WHERE id = ?`,
      [id],
      "strong",
    );
    const row = rows[0];
    return row ? token(row) : undefined;
  }

  return {
    async create(record, hash) {
      try {
        await driver.execute(
          `INSERT INTO access_tokens (${COLUMNS})
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL)`,
          [
            record.id,
            hash,
            record.name,
            record.sub,
            record.login,
            JSON.stringify(record.groups),
            JSON.stringify(record.scopes),
            record.version,
            record.createdAt,
            record.expiresAt,
          ],
        );
      } catch (failure) {
        const message = failure instanceof Error ? failure.message : String(failure);
        if (/UNIQUE constraint failed/i.test(message)) {
          throw new ConflictError(`${record.id} already exists`);
        }
        throw failure;
      }
      return record;
    },

    get,

    async findByHash(hash) {
      const rows = await driver.query<TokenRow>(
        `SELECT ${COLUMNS} FROM access_tokens WHERE token_hash = ?`,
        [hash],
        "strong",
      );
      const row = rows[0];
      return row ? token(row) : undefined;
    },

    async listFor(sub) {
      const rows = await driver.query<TokenRow>(
        `SELECT ${COLUMNS} FROM access_tokens WHERE sub = ? ORDER BY created_at DESC, id DESC`,
        [sub],
        "strong",
      );
      return rows.map(token);
    },

    async revoke(id, at) {
      // One conditional update, so two replicas revoking at once cannot both "succeed" and
      // no caller needs a read-then-write. A second call changes no row and says so.
      const result = await driver.execute(
        `UPDATE access_tokens
            SET revoked_at = ?, version = version + 1
          WHERE id = ? AND revoked_at IS NULL`,
        [at, id],
      );
      if (result.changes !== 1) return undefined;
      return get(id);
    },

    async touch(id, at) {
      const bucket = Math.floor(at / LAST_USED_BUCKET_SECONDS) * LAST_USED_BUCKET_SECONDS;
      try {
        // The comparison, not a read, decides whether this is the first use in the
        // bucket: a second update in the same bucket matches no row and writes nothing.
        await driver.execute(
          `UPDATE access_tokens SET last_used_at = ?
            WHERE id = ? AND (last_used_at IS NULL OR last_used_at < ?)`,
          [at, id, bucket],
        );
      } catch {
        // A last-used stamp is telemetry: losing one must not refuse a valid credential.
      }
    },
  };
}
