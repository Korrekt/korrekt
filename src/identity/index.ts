/**
 * Identity, as one import (0003).
 *
 * The routes need a service, the boot wiring needs a SQL store, and tests need the
 * memory one. Re-exporting them here keeps the registration lines in `src/index.ts`
 * and `src/api/v3/index.ts` short and keeps the file layout an implementation detail.
 */

export {
  createIdentityService,
  DEFAULT_IDENTITY_POLICY,
  IdentityError,
  RECOVERY_CODE_TTL_SECONDS,
} from "./service";
export type {
  AssertionResult,
  IdentityMail,
  IdentityPolicy,
  IdentityService,
  IdentityServiceOptions,
  OidcResolution,
  PasskeyView,
  ProviderInput,
  ProviderView,
} from "./service";
export { createMemoryIdentityStore, createSqlIdentityStore } from "./store";
export type {
  EmailCodeRecord,
  IdentityLink,
  IdentityStore,
  PasskeyRecord,
  ProviderRecord,
  RecoveryCodeRecord,
} from "./store";
export { attachIdentity, identityFor } from "./registry";
