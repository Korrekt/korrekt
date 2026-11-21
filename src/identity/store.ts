/**
 * Persistence for the identity tables (0003, schema 0005).
 *
 * The rest of the store speaks `Collection<T>` over the generic `records` table.
 * These rows are deliberately not records: a sign-in code is consumed by a
 * conditional UPDATE, and a passkey is looked up by credential id from an
 * unauthenticated request. Both want an index and an atomic statement, not a
 * read-then-write of a JSON document.
 *
 * Two implementations exist for the same reason the store has two: routes and
 * tests. The SQL one runs on `rqlite`/`bun:sqlite`; the memory one is what the
 * identity tests use, so expiry and reuse are tested without a database.
 */

import type { SqlDriver } from "../store/sql";

export interface PasskeyRecord {
  /** base64url credential id. */
  id: string;
  login: string;
  name: string;
  /** base64url COSE_Key bytes; the algorithm is inside the document. */
  publicKey: string;
  counter: number;
  createdAt: number;
  lastUsedAt?: number;
}

export interface EmailCodeRecord {
  id: string;
  login: string;
  address: string;
  codeHash: string;
  purpose: "sign-in" | "recovery";
  attempts: number;
  createdAt: number;
  expiresAt: number;
  consumedAt?: number;
}

export interface ChallengeRecord {
  id: string;
  login: string;
  kind: "register" | "assert";
  challenge: string;
  createdAt: number;
  expiresAt: number;
  consumedAt?: number;
}

export interface ProviderRecord {
  /** The slug in the sign-in URL. */
  id: string;
  name: string;
  issuer: string;
  clientId: string;
  clientSecret?: string;
  groupsClaim: string;
  /** provider group -> Korrekt group. */
  groupMapping: Record<string, string>;
  unmappedGroups: "keep" | "drop";
  autoProvision: boolean;
  autoLink: boolean;
  enabled: boolean;
  internalUrl?: string;
  createdAt: number;
  updatedAt: number;
  createdBy: string;
}

export interface IdentityLink {
  providerId: string;
  subject: string;
  login: string;
  email: string;
  linkedAt: number;
}

export interface RecoveryCodeRecord {
  id: string;
  login: string;
  codeHash: string;
  mintedBy: string;
  reason?: string;
  createdAt: number;
  expiresAt: number;
  consumedAt?: number;
}

export interface IdentityStore {
  listPasskeys(login: string): Promise<PasskeyRecord[]>;
  getPasskey(id: string): Promise<PasskeyRecord | undefined>;
  putPasskey(record: PasskeyRecord): Promise<void>;
  /** Update the counter and last-use stamp after a successful assertion. */
  touchPasskey(id: string, at: number, counter: number): Promise<void>;
  deletePasskey(id: string, login: string): Promise<boolean>;

  putChallenge(record: ChallengeRecord): Promise<void>;
  /** Single use: returns the row only to the caller that consumed it. */
  consumeChallenge(id: string, at: number): Promise<ChallengeRecord | undefined>;

  putEmailCode(record: EmailCodeRecord): Promise<void>;
  getEmailCode(id: string): Promise<EmailCodeRecord | undefined>;
  /** Newest unconsumed row for an account and purpose, expired or not. */
  latestEmailCode(input: {
    login: string;
    purpose: "sign-in" | "recovery";
  }): Promise<EmailCodeRecord | undefined>;
  consumeEmailCode(id: string, at: number): Promise<boolean>;
  countEmailCodesSince(input: {
    login?: string;
    address?: string;
    since: number;
  }): Promise<number>;
  incrementEmailCodeAttempts(id: string): Promise<number>;

  listProviders(): Promise<ProviderRecord[]>;
  getProvider(id: string): Promise<ProviderRecord | undefined>;
  putProvider(record: ProviderRecord): Promise<void>;
  deleteProvider(id: string): Promise<boolean>;

  getLink(providerId: string, subject: string): Promise<IdentityLink | undefined>;
  putLink(link: IdentityLink): Promise<void>;

  putRecoveryCode(record: RecoveryCodeRecord): Promise<void>;
  latestRecoveryCode(login: string): Promise<RecoveryCodeRecord | undefined>;
  consumeRecoveryCode(id: string, at: number): Promise<boolean>;

  getSetting(key: string): Promise<string | undefined>;
  setSetting(key: string, value: string, at: number): Promise<void>;
}

interface PasskeyRow {
  id: string;
  login: string;
  name: string;
  public_key: string;
  counter: number;
  created_at: number;
  last_used_at: number | null;
}

interface EmailCodeRow {
  id: string;
  login: string;
  address: string;
  code_hash: string;
  purpose: string;
  attempts: number;
  created_at: number;
  expires_at: number;
  consumed_at: number | null;
}

interface ChallengeRow {
  id: string;
  login: string;
  kind: string;
  challenge: string;
  created_at: number;
  expires_at: number;
  consumed_at: number | null;
}

interface ProviderRow {
  id: string;
  name: string;
  issuer: string;
  client_id: string;
  client_secret: string | null;
  groups_claim: string;
  group_mapping: string;
  unmapped_groups: string;
  auto_provision: number;
  auto_link: number;
  enabled: number;
  internal_url: string | null;
  created_at: number;
  updated_at: number;
  created_by: string;
}

interface LinkRow {
  provider_id: string;
  subject: string;
  login: string;
  email: string;
  linked_at: number;
}

interface RecoveryRow {
  id: string;
  login: string;
  code_hash: string;
  minted_by: string;
  reason: string | null;
  created_at: number;
  expires_at: number;
  consumed_at: number | null;
}

function emailCode(row: EmailCodeRow): EmailCodeRecord {
  return {
    id: row.id,
    login: row.login,
    address: row.address,
    codeHash: row.code_hash,
    purpose: row.purpose === "recovery" ? "recovery" : "sign-in",
    attempts: Number(row.attempts),
    createdAt: Number(row.created_at),
    expiresAt: Number(row.expires_at),
    ...(row.consumed_at === null || row.consumed_at === undefined
      ? {}
      : { consumedAt: Number(row.consumed_at) }),
  };
}

function provider(row: ProviderRow): ProviderRecord {
  let mapping: Record<string, string> = {};
  try {
    const parsed = JSON.parse(row.group_mapping) as unknown;
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      mapping = Object.fromEntries(
        Object.entries(parsed).filter(
          (entry): entry is [string, string] => typeof entry[1] === "string",
        ),
      );
    }
  } catch {
    // A malformed mapping is dropped rather than making every sign-in fail; the
    // provider row is still usable and an admin sees the empty map.
  }
  return {
    id: row.id,
    name: row.name,
    issuer: row.issuer,
    clientId: row.client_id,
    ...(row.client_secret === null ? {} : { clientSecret: row.client_secret }),
    groupsClaim: row.groups_claim,
    groupMapping: mapping,
    unmappedGroups: row.unmapped_groups === "drop" ? "drop" : "keep",
    autoProvision: Number(row.auto_provision) === 1,
    autoLink: Number(row.auto_link) === 1,
    enabled: Number(row.enabled) === 1,
    ...(row.internal_url === null ? {} : { internalUrl: row.internal_url }),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
    createdBy: row.created_by,
  };
}

function recovery(row: RecoveryRow): RecoveryCodeRecord {
  return {
    id: row.id,
    login: row.login,
    codeHash: row.code_hash,
    mintedBy: row.minted_by,
    ...(row.reason === null ? {} : { reason: row.reason }),
    createdAt: Number(row.created_at),
    expiresAt: Number(row.expires_at),
    ...(row.consumed_at === null || row.consumed_at === undefined
      ? {}
      : { consumedAt: Number(row.consumed_at) }),
  };
}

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

    async putEmailCode(record) {
      await driver.execute(
        `INSERT INTO identity_email_codes
           (id, login, address, code_hash, purpose, attempts, created_at, expires_at, consumed_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          record.id,
          record.login,
          record.address,
          record.codeHash,
          record.purpose,
          record.attempts,
          record.createdAt,
          record.expiresAt,
          record.consumedAt ?? null,
        ],
      );
    },

    async getEmailCode(id) {
      const rows = await driver.query<EmailCodeRow>(
        "SELECT * FROM identity_email_codes WHERE id = ?",
        [id],
        "strong",
      );
      const row = rows[0];
      return row ? emailCode(row) : undefined;
    },

    async latestEmailCode(input) {
      const rows = await driver.query<EmailCodeRow>(
        `SELECT * FROM identity_email_codes
         WHERE login = ? AND purpose = ? AND consumed_at IS NULL
         ORDER BY created_at DESC, id DESC
         LIMIT 1`,
        [input.login, input.purpose],
        "strong",
      );
      const row = rows[0];
      return row ? emailCode(row) : undefined;
    },

    async consumeEmailCode(id, at) {
      const result = await driver.execute(
        `UPDATE identity_email_codes SET consumed_at = ?
         WHERE id = ? AND consumed_at IS NULL AND expires_at > ?`,
        [at, id, at],
      );
      return result.changes === 1;
    },

    async countEmailCodesSince(input) {
      const clauses: string[] = ["created_at >= ?"];
      const params: Array<string | number> = [input.since];
      if (input.login !== undefined) {
        clauses.push("login = ?");
        params.push(input.login);
      }
      if (input.address !== undefined) {
        clauses.push("address = ?");
        params.push(input.address);
      }
      const rows = await driver.query<{ count: number }>(
        `SELECT COUNT(*) AS count FROM identity_email_codes WHERE ${clauses.join(" AND ")}`,
        params,
        "strong",
      );
      return Number(rows[0]?.count ?? 0);
    },

    async incrementEmailCodeAttempts(id) {
      const rows = await driver.executeRows<{ attempts: number }>(
        "UPDATE identity_email_codes SET attempts = attempts + 1 WHERE id = ? RETURNING attempts",
        [id],
      );
      return Number(rows[0]?.attempts ?? 0);
    },

    async listProviders() {
      const rows = await driver.query<ProviderRow>(
        "SELECT * FROM identity_providers ORDER BY id",
      );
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

/** The identity tests' store. Semantics match the SQL one, including single use. */
export function createMemoryIdentityStore(): IdentityStore {
  const passkeys = new Map<string, PasskeyRecord>();
  const challenges = new Map<string, ChallengeRecord>();
  const emailCodes = new Map<string, EmailCodeRecord>();
  const providers = new Map<string, ProviderRecord>();
  const links = new Map<string, IdentityLink>();
  const recoveryCodes = new Map<string, RecoveryCodeRecord>();
  const settings = new Map<string, string>();

  const linkKey = (providerId: string, subject: string) => `${providerId}\u0000${subject}`;

  return {
    async listPasskeys(login) {
      return [...passkeys.values()]
        .filter((record) => record.login === login)
        .sort((left, right) => left.createdAt - right.createdAt || left.id.localeCompare(right.id));
    },
    async getPasskey(id) {
      const record = passkeys.get(id);
      return record ? { ...record } : undefined;
    },
    async putPasskey(record) {
      passkeys.set(record.id, { ...record });
    },
    async touchPasskey(id, at, counter) {
      const record = passkeys.get(id);
      if (record) passkeys.set(id, { ...record, lastUsedAt: at, counter });
    },
    async deletePasskey(id, login) {
      const record = passkeys.get(id);
      if (!record || record.login !== login) return false;
      passkeys.delete(id);
      return true;
    },

    async putChallenge(record) {
      challenges.set(record.id, { ...record });
    },
    async consumeChallenge(id, at) {
      const record = challenges.get(id);
      if (!record || record.consumedAt !== undefined || record.expiresAt <= at) return undefined;
      challenges.set(id, { ...record, consumedAt: at });
      return { ...record, consumedAt: at };
    },

    async putEmailCode(record) {
      emailCodes.set(record.id, { ...record });
    },
    async getEmailCode(id) {
      const record = emailCodes.get(id);
      return record ? { ...record } : undefined;
    },
    async latestEmailCode(input) {
      const candidates = [...emailCodes.values()]
        .filter(
          (record) =>
            record.login === input.login &&
            record.purpose === input.purpose &&
            record.consumedAt === undefined,
        )
        .sort((left, right) => right.createdAt - left.createdAt || right.id.localeCompare(left.id));
      return candidates[0] ? { ...candidates[0] } : undefined;
    },
    async consumeEmailCode(id, at) {
      const record = emailCodes.get(id);
      if (!record || record.consumedAt !== undefined || record.expiresAt <= at) return false;
      emailCodes.set(id, { ...record, consumedAt: at });
      return true;
    },
    async countEmailCodesSince(input) {
      return [...emailCodes.values()].filter(
        (record) =>
          record.createdAt >= input.since &&
          (input.login === undefined || record.login === input.login) &&
          (input.address === undefined || record.address === input.address),
      ).length;
    },
    async incrementEmailCodeAttempts(id) {
      const record = emailCodes.get(id);
      if (!record) return 0;
      const attempts = record.attempts + 1;
      emailCodes.set(id, { ...record, attempts });
      return attempts;
    },

    async listProviders() {
      return [...providers.values()]
        .sort((left, right) => left.id.localeCompare(right.id))
        .map((record) => ({ ...record, groupMapping: { ...record.groupMapping } }));
    },
    async getProvider(id) {
      const record = providers.get(id);
      return record ? { ...record, groupMapping: { ...record.groupMapping } } : undefined;
    },
    async putProvider(record) {
      providers.set(record.id, { ...record, groupMapping: { ...record.groupMapping } });
    },
    async deleteProvider(id) {
      if (!providers.delete(id)) return false;
      for (const [key, link] of links) {
        if (link.providerId === id) links.delete(key);
      }
      return true;
    },

    async getLink(providerId, subject) {
      const record = links.get(linkKey(providerId, subject));
      return record ? { ...record } : undefined;
    },
    async putLink(link) {
      links.set(linkKey(link.providerId, link.subject), { ...link });
    },

    async putRecoveryCode(record) {
      recoveryCodes.set(record.id, { ...record });
    },
    async latestRecoveryCode(login) {
      const candidates = [...recoveryCodes.values()]
        .filter((record) => record.login === login && record.consumedAt === undefined)
        .sort((left, right) => right.createdAt - left.createdAt || right.id.localeCompare(left.id));
      return candidates[0] ? { ...candidates[0] } : undefined;
    },
    async consumeRecoveryCode(id, at) {
      const record = recoveryCodes.get(id);
      if (!record || record.consumedAt !== undefined || record.expiresAt <= at) return false;
      recoveryCodes.set(id, { ...record, consumedAt: at });
      return true;
    },

    async getSetting(key) {
      return settings.get(key);
    },
    async setSetting(key, value) {
      settings.set(key, value);
    },
  };
}
