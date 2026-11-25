/**
 * Persistence for the identity tables (0003, schema 0005).
 *
 * Two implementations exist for the same reason the store has two: routes and tests.
 * The SQL one runs on `rqlite`/`bun:sqlite`; the memory one is what the identity tests
 * use, so expiry and reuse are tested without a database.
 */

export { createMemoryIdentityStore } from "./memory";
export type {
  ChallengeRecord,
  IdentityLink,
  IdentityStore,
  PasskeyRecord,
  ProviderRecord,
  RecoveryCodeRecord,
} from "./records";
export { createSqlIdentityStore } from "./sql";
