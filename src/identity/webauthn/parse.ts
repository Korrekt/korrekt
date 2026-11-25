/** Parsing client data and authenticator data, and the checks both ceremonies share. */

import { parseCoseKey, type CoseKey } from "../cose";
import { FLAG_AT, FLAG_BE, FLAG_UP, FLAG_UV, RP_ID_HASH_BYTES, timingSafeEqual } from "./bytes";
import { WebAuthnError, type UserVerification } from "./types";

interface ClientData {
  type: string;
  challenge: string;
  origin: string;
  crossOrigin?: boolean;
}

export function parseClientData(bytes: Uint8Array, expectedType: string): ClientData {
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    throw new WebAuthnError("client_data");
  }
  if (typeof parsed !== "object" || parsed === null) throw new WebAuthnError("client_data");
  const data = parsed as Record<string, unknown>;
  if (typeof data.type !== "string" || data.type !== expectedType) {
    throw new WebAuthnError("ceremony_type");
  }
  if (typeof data.challenge !== "string" || data.challenge === "") {
    throw new WebAuthnError("challenge");
  }
  if (typeof data.origin !== "string" || data.origin === "") throw new WebAuthnError("origin");
  return {
    type: data.type,
    challenge: data.challenge,
    origin: data.origin,
    ...(typeof data.crossOrigin === "boolean" ? { crossOrigin: data.crossOrigin } : {}),
  };
}

export function sameOrigin(actual: string, expected: string): boolean {
  try {
    return new URL(actual).origin === new URL(expected).origin;
  } catch {
    return false;
  }
}

interface AuthenticatorData {
  raw: Uint8Array;
  flags: number;
  counter: number;
  attested?: {
    credentialId: Uint8Array;
    publicKey: Uint8Array;
    key: CoseKey;
  };
}

export function parseAuthenticatorData(
  bytes: Uint8Array,
  requireAttested: boolean,
): AuthenticatorData {
  if (bytes.length < RP_ID_HASH_BYTES + 5) throw new WebAuthnError("authenticator_data");
  const flags = bytes[32] ?? 0;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const counter = view.getUint32(33);

  if (!requireAttested) {
    // The extensions flag may append CBOR; assertions never need to read it, but a
    // truncated buffer still had to be at least the fixed part.
    return { raw: bytes, flags, counter };
  }
  if ((flags & FLAG_AT) === 0) throw new WebAuthnError("attested_data_missing");

  let offset = RP_ID_HASH_BYTES + 5 + 16;
  if (offset + 2 > bytes.length) throw new WebAuthnError("authenticator_data");
  const credentialIdLength = ((bytes[offset] ?? 0) << 8) | (bytes[offset + 1] ?? 0);
  offset += 2;
  if (credentialIdLength === 0 || offset + credentialIdLength > bytes.length) {
    throw new WebAuthnError("credential_id");
  }
  const credentialId = bytes.subarray(offset, offset + credentialIdLength);
  offset += credentialIdLength;

  const parsed = parseCoseKey(bytes, offset);
  return {
    raw: bytes,
    flags,
    counter,
    attested: { credentialId, publicKey: parsed.bytes, key: parsed.key },
  };
}

export function checkCommon(
  data: AuthenticatorData,
  expected: { rpIdHash: Uint8Array; userVerification: UserVerification; allowSynced: boolean },
): void {
  const rpIdHash = data.raw.subarray(0, RP_ID_HASH_BYTES);
  if (!timingSafeEqual(rpIdHash, expected.rpIdHash)) throw new WebAuthnError("rp_id");
  // User presence is not policy: a ceremony without it is not a person.
  if ((data.flags & FLAG_UP) === 0) throw new WebAuthnError("user_presence");
  if (expected.userVerification === "required" && (data.flags & FLAG_UV) === 0) {
    throw new WebAuthnError("user_verification");
  }
  if (!expected.allowSynced && (data.flags & FLAG_BE) !== 0) {
    throw new WebAuthnError("synced_passkey_refused");
  }
}
