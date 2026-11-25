/**
 * Identity: passkeys, providers, one-time codes and its settings (0003, 0074).
 *
 * This module owns the decisions and the store owns the rows. Routes call one
 * method per ceremony, so the checks that matter (challenge single use, counter
 * monotonicity, code expiry, single use) cannot be forgotten by a caller.
 *
 * No passwords exist anywhere here, and no credential is ever sent by email: a
 * one-time code is minted by a device that is already signed in, or by an
 * administrator, and handed over out of band. Every secret that is stored is
 * either a public key or a hash.
 *
 * Split by ceremony — settings, passkeys, providers and accounts — over one shared
 * context; this barrel composes them and stays the module callers import.
 */

import { accountMethods } from "./accounts";
import { createServiceContext } from "./context";
import { passkeyMethods } from "./passkeys";
import { providerMethods } from "./providers";
import { settingsMethods } from "./settings";
import type { IdentityService, IdentityServiceOptions } from "./types";

export { createMemoryIdentityStore, createSqlIdentityStore } from "../store";
export type { IdentityStore, PasskeyRecord, ProviderRecord, RecoveryCodeRecord } from "../store";
export { IdentityError } from "./errors";
export {
  DEFAULT_IDENTITY_POLICY,
  DEVICE_CODE_TTL_SECONDS,
  mergePolicy,
  RECOVERY_CODE_TTL_SECONDS,
  type IdentityPolicy,
} from "./policy";
export type {
  AssertionResult,
  IdentityService,
  IdentityServiceOptions,
  OidcResolution,
  PasskeyView,
  ProviderInput,
  ProviderView,
} from "./types";

export function createIdentityService(options: IdentityServiceOptions): IdentityService {
  const ctx = createServiceContext(options);
  return {
    ...settingsMethods(ctx),
    ...passkeyMethods(ctx),
    ...providerMethods(ctx),
    ...accountMethods(ctx),
  };
}
