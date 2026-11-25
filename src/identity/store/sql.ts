/**
 * The identity store on `rqlite`/`bun:sqlite` (0003, schema 0005).
 *
 * Rows live in their own tables rather than in `records`: a challenge is consumed by a
 * conditional UPDATE and a passkey is found by credential id, so both need an index and
 * one atomic statement.
 */

import type { SqlDriver } from "../../store/sql";
import {
  provider,
  recovery,
  type ChallengeRow,
  type LinkRow,
  type PasskeyRow,
  type ProviderRow,
  type RecoveryRow,
} from "./rows";
import type {
  ChallengeRecord,
  IdentityLink,
  IdentityStore,
  PasskeyRecord,
  ProviderRecord,
  RecoveryCodeRecord,
} from "./records";

export function createSqlIdentityStore(driver: SqlDriver): IdentityStore {
  return {
    async listPasskeys(login) {
      const rows = await driver.query<PasskeyRow>(
        "SELECT * FROM identity_passkeys WHERE login = ? ORDER BY created_at, id",
        [login],
        "strong",
      );
      return rows.map((row) => ({
        id: row.id,
        login: row.login,
        name: row.name,
        publicKey: row.public_key,
        counter: Number(row.counter),
        createdAt: Number(row.created_at),
        ...(row.last_used_at === null ? {} : { lastUsedAt: Number(row.last_used_at) }),
      }));
    },

    async getPasskey(id) {
      const rows = await driver.query<PasskeyRow>(
        "SELECT * FROM identity_passkeys WHERE id = ?",
        [id],
        "strong",
      );
      const row = rows[0];
      if (!row) return undefined;
      return {
        id: row.id,
        login: row.login,
        name: row.name,
        publicKey: row.public_key,
        counter: Number(row.counter),
        createdAt: Number(row.created_at),
        ...(row.last_used_at === null ? {} : { lastUsedAt: Number(row.last_used_at) }),
      };
    },

    async putPasskey(record) {
      await driver.execute(
        `INSERT INTO identity_passkeys
           (id, login, name, public_key, counter, created_at, last_used_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           login = excluded.login, name = excluded.name, public_key = excluded.public_key,
           counter = excluded.counter, last_used_at = excluded.last_used_at`,
        [
          record.id,
          record.login,
          record.name,
          record.publicKey,
          record.counter,
          record.createdAt,
          record.lastUsedAt ?? null,
        ],
      );
    },

    async touchPasskey(id, at, counter) {
      await driver.execute(
        "UPDATE identity_passkeys SET last_used_at = ?, counter = ? WHERE id = ?",
        [at, counter, id],
      );
    },

    async deletePasskey(id, login) {
      const result = await driver.execute(
        "DELETE FROM identity_passkeys WHERE id = ? AND login = ?",
        [id, login],
      );
      return result.changes === 1;
    },

    async putChallenge(record) {
      await driver.execute(
        `INSERT INTO identity_challenges
           (id, login, kind, challenge, created_at, expires_at, consumed_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [
          record.id,
          record.login,
          record.kind,
          record.challenge,
          record.createdAt,
          record.expiresAt,
          record.consumedAt ?? null,
        ],
      );
    },

    async consumeChallenge(id, at) {
      const rows = await driver.query<ChallengeRow>(
        "SELECT * FROM identity_challenges WHERE id = ?",
        [id],
        "strong",
      );
      const row = rows[0];
      if (!row) return undefined;
      const result = await driver.execute(
        `UPDATE identity_challenges SET consumed_at = ?
         WHERE id = ? AND consumed_at IS NULL AND expires_at > ?`,
        [at, id, at],
      );
      if (result.changes !== 1) return undefined;
      return {
        id: row.id,
        login: row.login,
        kind: row.kind === "register" ? "register" : "assert",
        challenge: row.challenge,
        createdAt: Number(row.created_at),
        expiresAt: Number(row.expires_at),
        consumedAt: at,
      };
    },

    async listProviders() {
      const rows = await driver.query<ProviderRow>("SELECT * FROM identity_providers ORDER BY id");
      return rows.map(provider);
    },

    async getProvider(id) {
      const rows = await driver.query<ProviderRow>(
        "SELECT * FROM identity_providers WHERE id = ?",
        [id],
        "strong",
      );
      const row = rows[0];
      return row ? provider(row) : undefined;
    },

    async putProvider(record) {
      await driver.execute(
        `INSERT INTO identity_providers
           (id, name, issuer, client_id, client_secret, groups_claim, group_mapping,
            unmapped_groups, auto_provision, auto_link, enabled, internal_url,
            created_at, updated_at, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           name = excluded.name, issuer = excluded.issuer, client_id = excluded.client_id,
           client_secret = excluded.client_secret, groups_claim = excluded.groups_claim,
           group_mapping = excluded.group_mapping, unmapped_groups = excluded.unmapped_groups,
           auto_provision = excluded.auto_provision, auto_link = excluded.auto_link,
           enabled = excluded.enabled, internal_url = excluded.internal_url,
           updated_at = excluded.updated_at`,
        [
          record.id,
          record.name,
          record.issuer,
          record.clientId,
          record.clientSecret ?? null,
          record.groupsClaim,
          JSON.stringify(record.groupMapping),
          record.unmappedGroups,
          record.autoProvision ? 1 : 0,
          record.autoLink ? 1 : 0,
          record.enabled ? 1 : 0,
          record.internalUrl ?? null,
          record.createdAt,
          record.updatedAt,
          record.createdBy,
        ],
      );
    },

    async deleteProvider(id) {
      const result = await driver.execute("DELETE FROM identity_providers WHERE id = ?", [id]);
      if (result.changes !== 1) return false;
      await driver.execute("DELETE FROM identity_links WHERE provider_id = ?", [id]);
      return true;
    },

    async getLink(providerId, subject) {
      const rows = await driver.query<LinkRow>(
        "SELECT * FROM identity_links WHERE provider_id = ? AND subject = ?",
        [providerId, subject],
        "strong",
      );
      const row = rows[0];
      if (!row) return undefined;
      return {
        providerId: row.provider_id,
        subject: row.subject,
        login: row.login,
        email: row.email,
        linkedAt: Number(row.linked_at),
      };
    },

    async putLink(link) {
      await driver.execute(
        `INSERT INTO identity_links (provider_id, subject, login, email, linked_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(provider_id, subject) DO UPDATE SET
           login = excluded.login, email = excluded.email, linked_at = excluded.linked_at`,
        [link.providerId, link.subject, link.login, link.email, link.linkedAt],
      );
    },

    async putRecoveryCode(record) {
      await driver.execute(
        `INSERT INTO identity_recovery_codes
           (id, login, code_hash, minted_by, reason, created_at, expires_at, consumed_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          record.id,
          record.login,
          record.codeHash,
          record.mintedBy,
          record.reason ?? null,
          record.createdAt,
          record.expiresAt,
          record.consumedAt ?? null,
        ],
      );
    },

    async latestRecoveryCode(login) {
      const rows = await driver.query<RecoveryRow>(
        `SELECT * FROM identity_recovery_codes
         WHERE login = ? AND consumed_at IS NULL
         ORDER BY created_at DESC, id DESC LIMIT 1`,
        [login],
        "strong",
      );
      const row = rows[0];
      return row ? recovery(row) : undefined;
    },

    async consumeRecoveryCode(id, at) {
      const result = await driver.execute(
        `UPDATE identity_recovery_codes SET consumed_at = ?
         WHERE id = ? AND consumed_at IS NULL AND expires_at > ?`,
        [at, id, at],
      );
      return result.changes === 1;
    },

    async getSetting(key) {
      const rows = await driver.query<{ value: string }>(
        "SELECT value FROM identity_settings WHERE key = ?",
        [key],
        "strong",
      );
      return rows[0]?.value;
    },

    async setSetting(key, value, at) {
      await driver.execute(
        `INSERT INTO identity_settings (key, value, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
        [key, value, at],
      );
    },
  };
}
