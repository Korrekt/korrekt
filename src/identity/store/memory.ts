/**
 * The identity tests' store. Semantics match the SQL one, including single use.
 *
 * It exists for the same reason the JSONL store does: expiry and reuse are testable
 * without a database, and the SQL store is the one that runs in production.
 */

import type {
  ChallengeRecord,
  IdentityLink,
  IdentityStore,
  PasskeyRecord,
  ProviderRecord,
  RecoveryCodeRecord,
} from "./records";

/** The identity tests' store. Semantics match the SQL one, including single use. */
export function createMemoryIdentityStore(): IdentityStore {
  const passkeys = new Map<string, PasskeyRecord>();
  const challenges = new Map<string, ChallengeRecord>();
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
