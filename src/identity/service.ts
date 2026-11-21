/**
 * Identity: passkeys, email codes, providers, recovery and its settings (0003).
 *
 * This module owns the decisions and the store owns the rows. Routes call one
 * method per ceremony, so the checks that matter (challenge single use, counter
 * monotonicity, code expiry, rate limits) cannot be forgotten by a caller.
 *
 * No passwords exist anywhere here. Every secret that is stored is either a
 * public key or a hash, and the only plaintext copy of a code is the one that
 * leaves through `deliver`.
 */

import type { AuditAction, Store, UserRecord } from "../store/types";
import { recordAudit } from "../lib/audit";
import { log } from "../lib/logger";
import { enqueueMail } from "../mail/outbox";
import { createOidcService, type OidcIdentity, type OidcService } from "../auth/oidc";
import {
  b64url,
  buildAssertionOptions,
  buildRegistrationOptions,
  CHALLENGE_TTL_SECONDS,
  newChallenge,
  unb64url,
  userHandleFor,
  verifyAssertion,
  verifyRegistration,
  WebAuthnError,
  type AssertionResponse,
  type AuthenticatorAttachment,
  type PasskeyPolicy,
  type RegistrationResponse,
  type UserVerification,
} from "./webauthn";
import { CoseKeyError } from "./cose";
import type {
  ChallengeRecord,
  EmailCodeRecord,
  IdentityStore,
  PasskeyRecord,
  ProviderRecord,
  RecoveryCodeRecord,
} from "./store";

export { createMemoryIdentityStore, createSqlIdentityStore } from "./store";
export type {
  EmailCodeRecord,
  IdentityStore,
  PasskeyRecord,
  ProviderRecord,
  RecoveryCodeRecord,
} from "./store";

export interface IdentityPolicy {
  passkeys: PasskeyPolicy;
  /** Defaults are the decision's: 7 days idle, 30 days absolute (0003). */
  sessions: { idleSeconds: number; absoluteSeconds: number };
  emailCodes: {
    ttlSeconds: number;
    maxPerAccountPerHour: number;
    maxPerAddressPerHour: number;
    maxAttempts: number;
  };
  accounts: { selfRegistration: boolean };
}

export const DEFAULT_IDENTITY_POLICY: IdentityPolicy = {
  passkeys: {
    userVerification: "required",
    allowSyncedPasskeys: true,
    authenticatorAttachment: "any",
  },
  sessions: { idleSeconds: 7 * 86_400, absoluteSeconds: 30 * 86_400 },
  emailCodes: {
    ttlSeconds: 3_600,
    maxPerAccountPerHour: 5,
    maxPerAddressPerHour: 5,
    maxAttempts: 10,
  },
  accounts: { selfRegistration: false },
};

/** How long an administrator-minted code lives. Short on purpose: a code on paper is a liability. */
export const RECOVERY_CODE_TTL_SECONDS = 24 * 3_600;

const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

export class IdentityError extends Error {
  constructor(
    readonly code: string,
    readonly status: number,
    /** Loggable detail; never echoed to the caller. */
    readonly detail?: string,
  ) {
    super(description(code, detail));
    this.name = "IdentityError";
  }
}

function description(code: string, detail?: string): string {
  return detail ? `identity: ${code} (${detail})` : `identity: ${code}`;
}

export interface IdentityMail {
  to: string;
  login: string;
  purpose: "sign-in" | "recovery";
  code: string;
  expiresAt: number;
}

export interface IdentityServiceOptions {
  store: Store;
  identity: IdentityStore;
  now: () => number;
  /** The deployment origin. Both the WebAuthn origin and the RP id come from it. */
  publicUrl: string;
  rpName?: string;
  /** Where a code goes. Defaults to the mail outbox when `mailFrom` resolves. */
  deliver?: (message: IdentityMail) => Promise<void> | void;
  /**
   * Envelope sender. A function is allowed so the service can be built before the
   * mail configuration is parsed, which is the order `src/index.ts` happens to have.
   */
  mailFrom?: string | (() => string | undefined);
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
  updatePolicy(patch: Record<string, unknown>, actor?: { sub: string; login: string }): Promise<IdentityPolicy>;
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

  requestEmailCode(input: {
    login: string;
    purpose?: "sign-in" | "recovery";
  }): Promise<{ sent: boolean; sentTo?: string; expiresAt: number }>;
  verifyEmailCode(input: {
    login: string;
    code: string;
    purpose?: "sign-in" | "recovery";
  }): Promise<{ login: string }>;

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

  requestRecoveryEmail(login: string): Promise<{ sent: boolean; sentTo?: string; expiresAt: number }>;
  redeemRecovery(input: { login: string; code: string }): Promise<{
    login: string;
    method: "email" | "admin";
  }>;
  mintRecoveryCode(input: {
    login: string;
    actor: { sub: string; login: string };
    reason?: string;
  }): Promise<{ code: string; expiresAt: number }>;
}

function clamp(value: unknown, fallback: number, low: number, high: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  const rounded = Math.floor(value);
  return rounded < low ? low : rounded > high ? high : rounded;
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return typeof value === "string" && (allowed as readonly string[]).includes(value)
    ? (value as T)
    : fallback;
}

function boolean(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
}

/**
 * Read a stored policy defensively. A row written by an older binary must not be
 * able to make sign-in fail: an unknown or missing field takes the default.
 */
export function mergePolicy(raw: unknown): IdentityPolicy {
  const source = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : {};
  const passkeys =
    typeof source.passkeys === "object" && source.passkeys !== null
      ? (source.passkeys as Record<string, unknown>)
      : {};
  const sessions =
    typeof source.sessions === "object" && source.sessions !== null
      ? (source.sessions as Record<string, unknown>)
      : {};
  const emailCodes =
    typeof source.emailCodes === "object" && source.emailCodes !== null
      ? (source.emailCodes as Record<string, unknown>)
      : {};
  const accounts =
    typeof source.accounts === "object" && source.accounts !== null
      ? (source.accounts as Record<string, unknown>)
      : {};

  const defaults = DEFAULT_IDENTITY_POLICY;
  const idleSeconds = clamp(sessions.idleSeconds, defaults.sessions.idleSeconds, 300, 90 * 86_400);
  const absoluteSeconds = clamp(
    sessions.absoluteSeconds,
    defaults.sessions.absoluteSeconds,
    idleSeconds,
    365 * 86_400,
  );

  return {
    passkeys: {
      userVerification: oneOf<UserVerification>(
        passkeys.userVerification,
        ["required", "preferred"],
        defaults.passkeys.userVerification,
      ),
      allowSyncedPasskeys: boolean(
        passkeys.allowSyncedPasskeys,
        defaults.passkeys.allowSyncedPasskeys,
      ),
      authenticatorAttachment: oneOf<AuthenticatorAttachment>(
        passkeys.authenticatorAttachment,
        ["platform", "cross-platform", "any"],
        defaults.passkeys.authenticatorAttachment,
      ),
    },
    sessions: { idleSeconds, absoluteSeconds },
    emailCodes: {
      ttlSeconds: clamp(emailCodes.ttlSeconds, defaults.emailCodes.ttlSeconds, 60, 86_400),
      maxPerAccountPerHour: clamp(
        emailCodes.maxPerAccountPerHour,
        defaults.emailCodes.maxPerAccountPerHour,
        1,
        100,
      ),
      maxPerAddressPerHour: clamp(
        emailCodes.maxPerAddressPerHour,
        defaults.emailCodes.maxPerAddressPerHour,
        1,
        100,
      ),
      maxAttempts: clamp(emailCodes.maxAttempts, defaults.emailCodes.maxAttempts, 1, 20),
    },
    accounts: {
      selfRegistration: boolean(
        accounts.selfRegistration,
        defaults.accounts.selfRegistration,
      ),
    },
  };
}

function normaliseCode(input: string): string {
  return input.toUpperCase().replace(/[^A-Z0-9]/g, "");
}

function generateCode(length: number, group: number): string {
  const bytes = crypto.getRandomValues(new Uint8Array(length));
  const chars = [...bytes].map((byte) => CODE_ALPHABET[byte % CODE_ALPHABET.length]);
  const groups: string[] = [];
  for (let index = 0; index < chars.length; index += group) {
    groups.push(chars.slice(index, index + group).join(""));
  }
  return groups.join("-");
}

/** `id` is the per-row salt: two people with code 123456 do not share a hash. */
async function hashCode(id: string, code: string): Promise<string> {
  const bytes = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(`${id}:${normaliseCode(code)}`),
  );
  return [...new Uint8Array(bytes)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function codeMatches(id: string, code: string, hash: string): Promise<boolean> {
  const candidate = await hashCode(id, code);
  if (candidate.length !== hash.length) return false;
  let difference = 0;
  for (let index = 0; index < candidate.length; index += 1) {
    difference |= candidate.charCodeAt(index) ^ hash.charCodeAt(index);
  }
  return difference === 0;
}

function maskAddress(address: string): string {
  const [local = "", domain = ""] = address.split("@");
  const visible = local.slice(0, 1);
  return `${visible}${"*".repeat(Math.max(1, local.length - 1))}@${domain}`;
}

function verifiedPrimaryEmail(user: UserRecord): string | undefined {
  const primary = (user.emails ?? []).find((entry) => entry.primary && entry.verified);
  if (primary) return primary.address;
  const any = (user.emails ?? []).find((entry) => entry.verified);
  if (any) return any.address;
  // `email` is written only after a provider says it is verified (or an admin sets it).
  return user.email;
}

function canonicalEmail(address: string): string {
  return address.trim().toLowerCase();
}

function section(patch: Record<string, unknown>, key: string): Record<string, unknown> | undefined {
  const value = patch[key];
  if (value === undefined) return undefined;
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new IdentityError("invalid_policy", 422, key);
  }
  return value as Record<string, unknown>;
}

function integerField(value: unknown, name: string, low: number, high: number): void {
  if (value === undefined) return;
  if (typeof value !== "number" || !Number.isInteger(value) || value < low || value > high) {
    throw new IdentityError("invalid_policy", 422, name);
  }
}

function booleanField(value: unknown, name: string): void {
  if (value !== undefined && typeof value !== "boolean") {
    throw new IdentityError("invalid_policy", 422, name);
  }
}

/**
 * The writer is strict where the reader is forgiving. Silently clamping an
 * administrator's 900-day absolute lifetime would leave a setting that displays one
 * number and enforces another.
 */
function validatePolicyPatch(patch: Record<string, unknown>): void {
  const passkeys = section(patch, "passkeys");
  if (passkeys) {
    if (
      passkeys.userVerification !== undefined &&
      !["required", "preferred"].includes(String(passkeys.userVerification))
    ) {
      throw new IdentityError("invalid_policy", 422, "userVerification");
    }
    booleanField(passkeys.allowSyncedPasskeys, "allowSyncedPasskeys");
    if (
      passkeys.authenticatorAttachment !== undefined &&
      !["platform", "cross-platform", "any"].includes(
        String(passkeys.authenticatorAttachment),
      )
    ) {
      throw new IdentityError("invalid_policy", 422, "authenticatorAttachment");
    }
  }
  const sessions = section(patch, "sessions");
  if (sessions) {
    integerField(sessions.idleSeconds, "idleSeconds", 300, 90 * 86_400);
    integerField(sessions.absoluteSeconds, "absoluteSeconds", 300, 365 * 86_400);
    if (
      typeof sessions.idleSeconds === "number" &&
      typeof sessions.absoluteSeconds === "number" &&
      sessions.absoluteSeconds < sessions.idleSeconds
    ) {
      throw new IdentityError("invalid_policy", 422, "absolute shorter than idle");
    }
  }
  const emailCodes = section(patch, "emailCodes");
  if (emailCodes) {
    integerField(emailCodes.ttlSeconds, "ttlSeconds", 60, 86_400);
    integerField(emailCodes.maxPerAccountPerHour, "maxPerAccountPerHour", 1, 100);
    integerField(emailCodes.maxPerAddressPerHour, "maxPerAddressPerHour", 1, 100);
    integerField(emailCodes.maxAttempts, "maxAttempts", 1, 20);
  }
  const accounts = section(patch, "accounts");
  if (accounts) booleanField(accounts.selfRegistration, "selfRegistration");
}

export function createIdentityService(options: IdentityServiceOptions): IdentityService {
  const { store, identity, now } = options;
  const rpId = new URL(options.publicUrl).hostname;
  const origin = new URL(options.publicUrl).origin;
  const rpName = options.rpName ?? rpId;

  async function audit(
    action: AuditAction,
    input: {
      actor?: { sub: string; login: string } | null;
      target?: string;
      detail?: Record<string, string | number | boolean>;
    },
  ): Promise<void> {
    await recordAudit(store, {
      at: now(),
      actor: input.actor,
      action,
      ...(input.target ? { target: input.target } : {}),
      ...(input.detail ? { detail: input.detail } : {}),
    });
  }

  async function readPolicy(): Promise<IdentityPolicy> {
    const raw = await identity.getSetting("policy");
    if (!raw) return mergePolicy(undefined);
    try {
      return mergePolicy(JSON.parse(raw) as unknown);
    } catch {
      log.warn("identity policy is not readable; using the defaults");
      return mergePolicy(undefined);
    }
  }

  async function deliver(message: IdentityMail): Promise<void> {
    if (options.deliver) {
      await options.deliver(message);
      return;
    }
    const from = typeof options.mailFrom === "function" ? options.mailFrom() : options.mailFrom;
    if (!from) {
      // No relay: refuse silently rather than write a code to the log. The route
      // still answers the same way, so the absence is not an account oracle.
      log.warn("identity code was generated but no mail sender is configured", {
        login: message.login,
      });
      return;
    }
    await enqueueMail(store, {
      to: message.to,
      from,
      subject:
        message.purpose === "recovery"
          ? "Korrekt recovery code"
          : "Korrekt sign-in code",
      text:
        `Your Korrekt ${message.purpose === "recovery" ? "recovery" : "sign-in"} code is ` +
        `${message.code}\n\nIt can be used once and expires in ` +
        `${Math.max(1, Math.round((message.expiresAt - now()) / 60))} minutes. If you did ` +
        `not ask for it, ignore this message.`,
      about: `identity-${message.purpose}`,
      at: now(),
    });
  }

  function passkeyView(record: PasskeyRecord): PasskeyView {
    return {
      id: record.id,
      name: record.name,
      createdAt: record.createdAt,
      ...(record.lastUsedAt === undefined ? {} : { lastUsedAt: record.lastUsedAt }),
    };
  }

  function providerView(record: ProviderRecord): ProviderView {
    return {
      id: record.id,
      name: record.name,
      issuer: record.issuer,
      clientId: record.clientId,
      hasSecret: typeof record.clientSecret === "string" && record.clientSecret !== "",
      groupsClaim: record.groupsClaim,
      groupMapping: { ...record.groupMapping },
      unmappedGroups: record.unmappedGroups,
      autoProvision: record.autoProvision,
      autoLink: record.autoLink,
      enabled: record.enabled,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
    };
  }

  async function consumeChallenge(
    id: string,
    kind: "register" | "assert",
  ): Promise<ChallengeRecord> {
    const record = await identity.consumeChallenge(id, now());
    if (!record || record.kind !== kind) {
      throw new IdentityError("challenge", 401, "unknown or already used");
    }
    return record;
  }

  async function finishAssertionGuarded(
    input: Parameters<IdentityService["finishPasskeyAssertion"]>[0],
  ): Promise<AssertionResult> {
    try {
      return await finishAssertion(input);
    } catch (error) {
      if (error instanceof WebAuthnError) {
        throw new IdentityError("passkey_refused", 401, error.reason);
      }
      if (error instanceof CoseKeyError) {
        throw new IdentityError("passkey_refused", 401, error.message);
      }
      throw error;
    }
  }

  async function finishAssertion(
    input: Parameters<IdentityService["finishPasskeyAssertion"]>[0],
  ): Promise<AssertionResult> {
    const at = now();
    const challenge = await consumeChallenge(input.challengeId, "assert");
    const rawCredentialId = unb64url(input.credential.id);
    if (!rawCredentialId) throw new IdentityError("passkey_refused", 401, "credential id");

    const stored = await identity.getPasskey(b64url(rawCredentialId));
    if (!stored) throw new IdentityError("passkey_refused", 401, "unknown credential");
    // A challenge requested for one account cannot complete another account's ceremony;
    // a discoverable (login-less) challenge carries no account and is decided by the key.
    if (challenge.login !== "" && challenge.login !== stored.login) {
      throw new IdentityError("challenge", 401, "challenge belongs to another account");
    }
    const publicKey = unb64url(stored.publicKey);
    if (!publicKey) throw new IdentityError("passkey_refused", 401, "stored key is unreadable");

    const policy = await readPolicy();
    const verified = await verifyAssertion({
      response: input.credential,
      expected: {
        challenge: challenge.challenge,
        origin,
        rpId,
        publicKey,
        counter: stored.counter,
      },
      policy: policy.passkeys,
    });

    if (verified.userHandle) {
      const expectedHandle = await userHandleFor(stored.login);
      if (b64url(expectedHandle) !== b64url(verified.userHandle)) {
        throw new IdentityError("passkey_refused", 401, "user handle");
      }
    }

    await identity.touchPasskey(stored.id, at, verified.counter);
    await audit("session.login", {
      actor: { sub: `passkey:${stored.id}`, login: stored.login },
      target: stored.login,
      detail: { method: "passkey", credential: stored.name },
    });
    return { login: stored.login, passkeyId: stored.id, name: stored.name };
  }

  async function findAccountByVerifiedEmail(address: string): Promise<UserRecord | undefined> {
    const wanted = canonicalEmail(address);
    for (const user of await store.users.list()) {
      if (user.email && canonicalEmail(user.email) === wanted) return user;
      if (
        (user.emails ?? []).some(
          (entry) => entry.verified && canonicalEmail(entry.address) === wanted,
        )
      ) {
        return user;
      }
    }
    return undefined;
  }

  async function uniqueLogin(address: string): Promise<string> {
    const local = (address.split("@")[0] ?? "user")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 39);
    const base = local === "" ? "user" : local;
    for (let suffix = 0; suffix < 1_000; suffix += 1) {
      const candidate = suffix === 0 ? base : `${base}-${suffix + 1}`;
      if (!(await store.users.has(candidate))) return candidate;
    }
    throw new IdentityError("login_unavailable", 409);
  }

  async function groupsFor(provider: ProviderRecord, claims: string[]): Promise<string[]> {
    const groups = new Set<string>();
    for (const claim of claims) {
      const mapped = provider.groupMapping[claim];
      if (mapped !== undefined) {
        if (mapped !== "") groups.add(mapped);
        continue;
      }
      if (provider.unmappedGroups === "keep") groups.add(claim);
    }
    return [...groups];
  }

  async function resolveOidcLogin(
    providerId: string,
    tokenIdentity: OidcIdentity,
  ): Promise<OidcResolution> {
    const provider = await identity.getProvider(providerId);
    if (!provider) throw new IdentityError("unknown_provider", 404);
    if (!provider.enabled) throw new IdentityError("provider_disabled", 403);
    if (!tokenIdentity.sub) throw new IdentityError("no_subject", 401);

    const groups = await groupsFor(provider, tokenIdentity.groups);
    const existing = await identity.getLink(provider.id, tokenIdentity.sub);
    if (existing) return { login: existing.login, groups, created: false, linked: false };

    if (!tokenIdentity.email) {
      throw new IdentityError("email_required", 400, "provider asserted no email");
    }
    // Auto-linking is the dangerous half: an unverified address is a claim, not proof,
    // and linking on it would hand someone else's account to whoever controls the claim.
    if (tokenIdentity.emailVerified !== true) {
      throw new IdentityError("email_unverified", 403, "auto-link needs a verified email");
    }

    const address = canonicalEmail(tokenIdentity.email);
    const account = await findAccountByVerifiedEmail(address);

    if (account) {
      if (!provider.autoLink) {
        throw new IdentityError("link_disabled", 403, "provider may not link existing accounts");
      }
      await identity.putLink({
        providerId: provider.id,
        subject: tokenIdentity.sub,
        login: account.login,
        email: address,
        linkedAt: now(),
      });
      await audit("identity.link", {
        actor: { sub: `provider:${provider.id}`, login: account.login },
        target: account.login,
        detail: { provider: provider.id, created: false },
      });
      return { login: account.login, groups, created: false, linked: true };
    }

    if (!provider.autoProvision) {
      throw new IdentityError("provision_disabled", 403, "no account and auto-provision is off");
    }

    const login = await uniqueLogin(address);
    const at = now();
    const record: UserRecord = {
      id: login,
      version: 1,
      login,
      email: address,
      emails: [
        { address, primary: true, verified: true, visibility: "private", addedAt: at },
      ],
      updatedAt: at,
    };
    await store.users.put(record, 0);
    await identity.putLink({
      providerId: provider.id,
      subject: tokenIdentity.sub,
      login,
      email: address,
      linkedAt: at,
    });
    await audit("identity.link", {
      actor: { sub: `provider:${provider.id}`, login },
      target: login,
      detail: { provider: provider.id, created: true },
    });
    return { login, groups, created: true, linked: true };
  }

  const service: IdentityService = {
    async policy() {
      return readPolicy();
    },

    async updatePolicy(patch, actor) {
      validatePolicyPatch(patch);
      const current = await readPolicy();
      const merged = mergePolicy({
        passkeys: { ...current.passkeys, ...(patch.passkeys as object | undefined) },
        sessions: { ...current.sessions, ...(patch.sessions as object | undefined) },
        emailCodes: { ...current.emailCodes, ...(patch.emailCodes as object | undefined) },
        accounts: { ...current.accounts, ...(patch.accounts as object | undefined) },
      });
      if (merged.sessions.absoluteSeconds < merged.sessions.idleSeconds) {
        throw new IdentityError("invalid_policy", 422, "absolute lifetime shorter than idle");
      }
      await identity.setSetting("policy", JSON.stringify(merged), now());
      await audit("identity.settings", {
        actor: actor ?? null,
        target: "identity",
        detail: {
          idleSeconds: merged.sessions.idleSeconds,
          absoluteSeconds: merged.sessions.absoluteSeconds,
          userVerification: merged.passkeys.userVerification,
        },
      });
      // The session window decides how long a stolen cookie lives, so it gets its own
      // record even when the same request also changed a passkey setting.
      if (patch.sessions && typeof patch.sessions === "object" && Object.keys(patch.sessions).length > 0) {
        await audit("session.settings", {
          actor: actor ?? null,
          target: "identity",
          detail: {
            idleSeconds: merged.sessions.idleSeconds,
            absoluteSeconds: merged.sessions.absoluteSeconds,
          },
        });
      }
      return merged;
    },

    async sessionLifetime() {
      const policy = await readPolicy();
      return {
        idleSeconds: policy.sessions.idleSeconds,
        absoluteSeconds: policy.sessions.absoluteSeconds,
      };
    },

    async listPasskeys(login) {
      return (await identity.listPasskeys(login)).map(passkeyView);
    },

    async beginPasskeyRegistration(login, displayName) {
      const at = now();
      const policy = await readPolicy();
      const challengeId = crypto.randomUUID();
      const challenge = b64url(newChallenge());
      await identity.putChallenge({
        id: challengeId,
        login,
        kind: "register",
        challenge,
        createdAt: at,
        expiresAt: at + CHALLENGE_TTL_SECONDS,
      });
      const existing = await identity.listPasskeys(login);
      const profile = await store.users.get(login);
      const options = await buildRegistrationOptions({
        rpId,
        rpName,
        login,
        displayName: displayName ?? profile?.displayName,
        challenge,
        policy: policy.passkeys,
        exclude: existing.map((record) => ({ id: record.id })),
      });
      return { challengeId, expiresAt: at + CHALLENGE_TTL_SECONDS, options };
    },

    async finishPasskeyRegistration(login, input) {
      const at = now();
      const challengeRecord = await consumeChallenge(input.challengeId, "register");
      if (challengeRecord.login !== login) {
        throw new IdentityError("challenge", 401, "challenge belongs to another account");
      }
      const policy = await readPolicy();
      let verified;
      try {
        verified = await verifyRegistration({
          response: input.credential,
          expected: { challenge: challengeRecord.challenge, origin, rpId },
          policy: policy.passkeys,
        });
      } catch (error) {
        if (error instanceof WebAuthnError) {
          throw new IdentityError("passkey_refused", 401, error.reason);
        }
        if (error instanceof CoseKeyError) {
          throw new IdentityError("passkey_refused", 401, error.message);
        }
        throw error;
      }
      if (await identity.getPasskey(verified.credentialId)) {
        throw new IdentityError("credential_exists", 409);
      }
      const name = (input.name ?? "").trim().slice(0, 60) || "Passkey";
      const record: PasskeyRecord = {
        id: verified.credentialId,
        login,
        name,
        publicKey: b64url(verified.publicKey),
        counter: verified.counter,
        createdAt: at,
      };
      await identity.putPasskey(record);
      await audit("passkey.register", {
        actor: { sub: login, login },
        target: login,
        detail: { name, algorithm: verified.algorithm },
      });
      return passkeyView(record);
    },

    async removePasskey(login, id) {
      const removed = await identity.deletePasskey(id, login);
      if (removed) {
        await audit("passkey.delete", {
          actor: { sub: login, login },
          target: login,
          detail: { credential: id.slice(0, 32) },
        });
      }
      return removed;
    },

    async beginPasskeyAssertion(login) {
      const at = now();
      const policy = await readPolicy();
      const challengeId = crypto.randomUUID();
      const challenge = b64url(newChallenge());
      await identity.putChallenge({
        id: challengeId,
        login: login ?? "",
        kind: "assert",
        challenge,
        createdAt: at,
        expiresAt: at + CHALLENGE_TTL_SECONDS,
      });
      const allow = login
        ? (await identity.listPasskeys(login)).map((record) => ({ id: record.id }))
        : [];
      return {
        challengeId,
        expiresAt: at + CHALLENGE_TTL_SECONDS,
        options: buildAssertionOptions({
          rpId,
          challenge,
          ...(login ? { login } : {}),
          allow,
          policy: policy.passkeys,
        }),
      };
    },

    async finishPasskeyAssertion(input) {
      return finishAssertionGuarded(input);
    },

    async requestEmailCode(input) {
      const at = now();
      const policy = await readPolicy();
      const purpose = input.purpose ?? "sign-in";
      const expiresAt = at + policy.emailCodes.ttlSeconds;

      const user = await store.users.get(input.login);
      // An unknown account gets the same answer and the same shape. Only a real,
      // verified address ever receives mail, so this is not an account oracle.
      if (!user) return { sent: false, expiresAt };
      const address = verifiedPrimaryEmail(user);
      if (!address) return { sent: false, expiresAt };

      const since = at - 3_600;
      if (
        (await identity.countEmailCodesSince({ login: input.login, since })) >=
        policy.emailCodes.maxPerAccountPerHour
      ) {
        throw new IdentityError("rate_limited", 429, "account");
      }
      if (
        (await identity.countEmailCodesSince({ address: canonicalEmail(address), since })) >=
        policy.emailCodes.maxPerAddressPerHour
      ) {
        throw new IdentityError("rate_limited", 429, "address");
      }

      const id = crypto.randomUUID();
      const code = generateCode(8, 4);
      const record: EmailCodeRecord = {
        id,
        login: input.login,
        address: canonicalEmail(address),
        codeHash: await hashCode(id, code),
        purpose,
        attempts: 0,
        createdAt: at,
        expiresAt,
      };
      await identity.putEmailCode(record);
      await deliver({ to: address, login: input.login, purpose, code, expiresAt });
      await audit("identity.email_code", {
        actor: { sub: input.login, login: input.login },
        target: input.login,
        detail: { purpose, sent: true },
      });
      return { sent: true, sentTo: maskAddress(address), expiresAt };
    },

    async verifyEmailCode(input) {
      const at = now();
      const purpose = input.purpose ?? "sign-in";
      const policy = await readPolicy();
      const record = await identity.latestEmailCode({ login: input.login, purpose });
      if (!record) throw new IdentityError("invalid_code", 401, "no live code");
      if (record.expiresAt <= at) throw new IdentityError("expired_code", 401);
      if (record.attempts >= policy.emailCodes.maxAttempts) {
        throw new IdentityError("too_many_attempts", 401);
      }
      if (!(await codeMatches(record.id, input.code, record.codeHash))) {
        const attempts = await identity.incrementEmailCodeAttempts(record.id);
        await audit("identity.email_code", {
          actor: { sub: input.login, login: input.login },
          target: input.login,
          detail: { purpose, result: "failed", attempts },
        });
        throw new IdentityError("invalid_code", 401, "wrong code");
      }
      if (!(await identity.consumeEmailCode(record.id, at))) {
        throw new IdentityError("invalid_code", 401, "already used");
      }
      await audit("identity.email_code", {
        actor: { sub: input.login, login: input.login },
        target: input.login,
        detail: { purpose, result: "accepted" },
      });
      return { login: input.login };
    },

    async listProviders() {
      return (await identity.listProviders()).map(providerView);
    },

    async provider(id) {
      return identity.getProvider(id);
    },

    async saveProvider(input, actor) {
      const name = input.name.trim();
      if (name === "") throw new IdentityError("invalid_provider", 422, "name");
      const id = (input.id ?? name)
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 40);
      if (id === "") throw new IdentityError("invalid_provider", 422, "id");
      let issuer: URL;
      try {
        issuer = new URL(input.issuer);
      } catch {
        throw new IdentityError("invalid_provider", 422, "issuer");
      }
      if (issuer.protocol !== "https:" && issuer.protocol !== "http:") {
        throw new IdentityError("invalid_provider", 422, "issuer scheme");
      }
      if (input.clientId.trim() === "") {
        throw new IdentityError("invalid_provider", 422, "client id");
      }

      const at = now();
      const existing = await identity.getProvider(id);
      const secret =
        input.clientSecret === undefined
          ? existing?.clientSecret
          : input.clientSecret === null || input.clientSecret === ""
            ? undefined
            : input.clientSecret;
      const record: ProviderRecord = {
        id,
        name: name.slice(0, 80),
        issuer: issuer.toString().replace(/\/+$/, ""),
        clientId: input.clientId.trim(),
        ...(secret ? { clientSecret: secret } : {}),
        groupsClaim: (input.groupsClaim ?? existing?.groupsClaim ?? "groups").trim() || "groups",
        groupMapping: input.groupMapping ?? existing?.groupMapping ?? {},
        unmappedGroups: input.unmappedGroups ?? existing?.unmappedGroups ?? "keep",
        autoProvision: input.autoProvision ?? existing?.autoProvision ?? false,
        autoLink: input.autoLink ?? existing?.autoLink ?? true,
        enabled: input.enabled ?? existing?.enabled ?? true,
        ...(input.internalUrl === null
          ? {}
          : input.internalUrl
            ? { internalUrl: input.internalUrl }
            : existing?.internalUrl
              ? { internalUrl: existing.internalUrl }
              : {}),
        createdAt: existing?.createdAt ?? at,
        updatedAt: at,
        createdBy: existing?.createdBy ?? actor?.login ?? "",
      };
      await identity.putProvider(record);
      await audit("identity.provider", {
        actor: actor ?? null,
        target: id,
        detail: {
          created: !existing,
          enabled: record.enabled,
          autoProvision: record.autoProvision,
          autoLink: record.autoLink,
        },
      });
      return providerView(record);
    },

    async removeProvider(id, actor) {
      const removed = await identity.deleteProvider(id);
      if (removed) {
        await audit("identity.provider", {
          actor: actor ?? null,
          target: id,
          detail: { deleted: true },
        });
      }
      return removed;
    },

    async ensureLegacyProvider(input) {
      const existing = await identity.getProvider("default");
      if (existing) return existing;
      if (!input.issuer || !input.clientId) return undefined;
      // Only when no provider row exists: a deployment that has moved to rows must
      // not have the environment's single provider reappear behind its back.
      if ((await identity.listProviders()).length > 0) return undefined;
      const at = now();
      const record: ProviderRecord = {
        id: "default",
        name: "Single sign-on",
        issuer: input.issuer.replace(/\/+$/, ""),
        clientId: input.clientId,
        ...(input.clientSecret ? { clientSecret: input.clientSecret } : {}),
        groupsClaim: input.groupsClaim ?? "groups",
        groupMapping: {},
        unmappedGroups: "keep",
        autoProvision: false,
        autoLink: true,
        enabled: true,
        ...(input.internalUrl ? { internalUrl: input.internalUrl } : {}),
        createdAt: at,
        updatedAt: at,
        createdBy: "",
      };
      await identity.putProvider(record);
      return record;
    },

    async resolveOidcLogin(providerId, tokenIdentity) {
      return resolveOidcLogin(providerId, tokenIdentity);
    },

    oidcFor(provider) {
      return createOidcService({
        issuer: provider.issuer,
        clientId: provider.clientId,
        clientSecret: provider.clientSecret,
        groupsClaim: provider.groupsClaim,
        publicUrl: options.publicUrl,
        redirectUri: `${options.publicUrl.replace(/\/+$/, "")}/auth/oidc/${provider.id}/callback`,
        ...(provider.internalUrl
          ? { internalUrl: provider.internalUrl }
          : options.oidc?.internalUrl
            ? { internalUrl: options.oidc.internalUrl }
            : {}),
        now: () => now(),
        ...(options.oidc?.fetch ? { fetch: options.oidc.fetch } : {}),
      });
    },

    async requestRecoveryEmail(login) {
      return service.requestEmailCode({ login, purpose: "recovery" });
    },

    async redeemRecovery(input) {
      const at = now();
      // Email first, as the decision says. A failure here is not final: the admin
      // code is the path for when the mailbox is gone.
      try {
        const record = await identity.latestEmailCode({
          login: input.login,
          purpose: "recovery",
        });
        const policy = await readPolicy();
        if (record && record.expiresAt > at && record.attempts < policy.emailCodes.maxAttempts) {
          if (await codeMatches(record.id, input.code, record.codeHash)) {
            if (await identity.consumeEmailCode(record.id, at)) {
              await audit("identity.recovery", {
                actor: { sub: input.login, login: input.login },
                target: input.login,
                detail: { method: "email" },
              });
              return { login: input.login, method: "email" };
            }
          } else {
            await identity.incrementEmailCodeAttempts(record.id);
          }
        }
      } catch (error) {
        if (!(error instanceof IdentityError)) throw error;
      }

      const recovery = await identity.latestRecoveryCode(input.login);
      if (!recovery) throw new IdentityError("invalid_code", 401, "no live recovery code");
      if (recovery.expiresAt <= at) throw new IdentityError("expired_code", 401);
      if (!(await codeMatches(recovery.id, input.code, recovery.codeHash))) {
        await audit("identity.recovery", {
          actor: { sub: input.login, login: input.login },
          target: input.login,
          detail: { method: "admin", result: "failed" },
        });
        throw new IdentityError("invalid_code", 401, "wrong recovery code");
      }
      if (!(await identity.consumeRecoveryCode(recovery.id, at))) {
        throw new IdentityError("invalid_code", 401, "already used");
      }
      await audit("identity.recovery", {
        actor: { sub: input.login, login: input.login },
        target: input.login,
        detail: { method: "admin" },
      });
      return { login: input.login, method: "admin" };
    },

    async mintRecoveryCode(input) {
      const user = await store.users.get(input.login);
      if (!user) throw new IdentityError("unknown_account", 404);
      const at = now();
      const id = crypto.randomUUID();
      const code = generateCode(16, 4);
      const expiresAt = at + RECOVERY_CODE_TTL_SECONDS;
      const record: RecoveryCodeRecord = {
        id,
        login: input.login,
        codeHash: await hashCode(id, code),
        mintedBy: input.actor.login,
        ...(input.reason ? { reason: input.reason.slice(0, 200) } : {}),
        createdAt: at,
        expiresAt,
      };
      await identity.putRecoveryCode(record);
      await audit("identity.recovery", {
        actor: input.actor,
        target: input.login,
        detail: { minted: true, expiresAt },
      });
      return { code, expiresAt };
    },
  };
  return service;
}
