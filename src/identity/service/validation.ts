/** What an administrator may send to `updatePolicy`, checked field by field. */

import { IdentityError } from "./errors";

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
export function validatePolicyPatch(patch: Record<string, unknown>): void {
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
      !["platform", "cross-platform", "any"].includes(String(passkeys.authenticatorAttachment))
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
  const accounts = section(patch, "accounts");
}
