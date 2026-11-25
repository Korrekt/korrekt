/**
 * The identity settings an administrator may change (0003): passkey policy and the
 * session window.
 *
 * Read defensively and written strictly: a row written by an older binary must not be
 * able to make sign-in fail, and a value an administrator typed must not be clamped
 * silently into a setting that displays one number and enforces another.
 */

import type { AuthenticatorAttachment, PasskeyPolicy, UserVerification } from "../webauthn";

export interface IdentityPolicy {
  passkeys: PasskeyPolicy;
  /** Defaults are the decision's: 7 days idle, 30 days absolute (0003). */
  sessions: { idleSeconds: number; absoluteSeconds: number };
}

export const DEFAULT_IDENTITY_POLICY: IdentityPolicy = {
  passkeys: {
    userVerification: "required",
    allowSyncedPasskeys: true,
    authenticatorAttachment: "any",
  },
  sessions: { idleSeconds: 7 * 86_400, absoluteSeconds: 30 * 86_400 },
};

/**
 * An administrator's code lives a day: handing it over is a conversation that may
 * happen hours later. A code minted by a signed-in device is for the phone in the
 * other hand, so it lives minutes.
 */
export const RECOVERY_CODE_TTL_SECONDS = 24 * 3_600;
export const DEVICE_CODE_TTL_SECONDS = 15 * 60;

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
  };
}
