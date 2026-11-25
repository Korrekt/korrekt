/** The identity service's shapes: its options, the views it returns and its contract. */

import type { OidcIdentity, OidcService } from "../../auth/oidc";
import type { Store, UserRecord } from "../../store/types";
import type { AssertionResponse, RegistrationResponse } from "../webauthn";
import type { IdentityStore, PasskeyRecord, ProviderRecord } from "../store";
import type { IdentityPolicy } from "./policy";

export interface IdentityServiceOptions {
  store: Store;
  identity: IdentityStore;
  now: () => number;
  /** The deployment origin. Both the WebAuthn origin and the RP id come from it. */
  publicUrl: string;
  rpName?: string;
  /** Per-provider discovery can be pointed at an internal host, like the single-provider flow. */
  oidc?: { internalUrl?: string; fetch?: typeof fetch };
}

export interface PasskeyView {
  id: string;
  name: string;
  createdAt: number;
  lastUsedAt?: number;
}

export interface AssertionResult {
  login: string;
  passkeyId: string;
  name: string;
}

export interface ProviderView {
  id: string;
  name: string;
  issuer: string;
  clientId: string;
  hasSecret: boolean;
  groupsClaim: string;
  groupMapping: Record<string, string>;
  unmappedGroups: "keep" | "drop";
  autoProvision: boolean;
  autoLink: boolean;
  enabled: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface ProviderInput {
  id?: string;
  name: string;
  issuer: string;
  clientId: string;
  clientSecret?: string | null;
  groupsClaim?: string;
  groupMapping?: Record<string, string>;
  unmappedGroups?: "keep" | "drop";
  autoProvision?: boolean;
  autoLink?: boolean;
  enabled?: boolean;
  internalUrl?: string | null;
}

export interface OidcResolution {
  login: string;
  groups: string[];
  created: boolean;
  linked: boolean;
}

export interface IdentityService {
  policy(): Promise<IdentityPolicy>;
  updatePolicy(
    patch: Record<string, unknown>,
    actor?: { sub: string; login: string },
  ): Promise<IdentityPolicy>;
  sessionLifetime(): Promise<{ idleSeconds: number; absoluteSeconds: number }>;

  listPasskeys(login: string): Promise<PasskeyView[]>;
  beginPasskeyRegistration(
    login: string,
    displayName?: string,
  ): Promise<{ challengeId: string; expiresAt: number; options: Record<string, unknown> }>;
  finishPasskeyRegistration(
    login: string,
    input: { name?: string; challengeId: string; credential: RegistrationResponse },
  ): Promise<PasskeyView>;
  removePasskey(login: string, id: string): Promise<boolean>;
  beginPasskeyAssertion(
    login?: string,
  ): Promise<{ challengeId: string; expiresAt: number; options: Record<string, unknown> }>;
  finishPasskeyAssertion(input: {
    challengeId: string;
    credential: AssertionResponse;
  }): Promise<AssertionResult>;

  listProviders(): Promise<ProviderView[]>;
  provider(id: string): Promise<ProviderRecord | undefined>;
  saveProvider(input: ProviderInput, actor?: { sub: string; login: string }): Promise<ProviderView>;
  removeProvider(id: string, actor?: { sub: string; login: string }): Promise<boolean>;
  ensureLegacyProvider(input: {
    issuer?: string;
    clientId?: string;
    clientSecret?: string;
    groupsClaim?: string;
    internalUrl?: string;
  }): Promise<ProviderRecord | undefined>;
  resolveOidcLogin(providerId: string, identity: OidcIdentity): Promise<OidcResolution>;
  oidcFor(provider: ProviderRecord): OidcService;

  /**
   * Create an account with nothing but a login and a display name (0079).
   *
   * For a deployment with no identity provider, where an account otherwise cannot come
   * into existence at all. The caller mints the first sign-in code; the person spends it
   * and enrols a passkey. No password exists and nothing is emailed (0074).
   */
  createAccount(
    input: { login: string; displayName?: string },
    actor: { sub: string; login: string },
  ): Promise<UserRecord>;
  /**
   * Spend a one-time code. The code may have been minted by an administrator or by
   * a device that was already signed in; the store cannot tell them apart, and that is
   * deliberate — one verifier, one expiry rule, one single-use check.
   */
  redeemSignInCode(input: { login: string; code: string }): Promise<{
    login: string;
    method: "admin" | "device";
  }>;
  /**
   * Mint a code for somebody. The actor decides the lifetime: acting for yourself is a
   * device code and lives minutes; acting for another person is an administrator's code
   * and lives a day.
   */
  mintSignInCode(input: {
    login: string;
    actor: { sub: string; login: string };
    reason?: string;
  }): Promise<{ code: string; expiresAt: number }>;
}
