/**
 * WebAuthn registration and assertion verification, over `crypto.subtle` (0003).
 *
 * No library and no attestation trust: Korrekt is a self-hosted forge, not an
 * authenticator vendor, and a certificate chain it cannot name proves nothing.
 * What is checked is exactly what protects the account:
 *
 *   - the ceremony type, the challenge we issued, and the origin;
 *   - the relying-party id hash in the authenticator data;
 *   - user presence, and user verification when the policy requires it;
 *   - the signature from the registered public key, counter monotonicity;
 *   - the backup-eligibility flag when the policy forbids synced passkeys.
 *
 * Attestation formats accepted are `none` and `packed` with self-attestation
 * (no `x5c`). Anything that claims a certificate chain is refused rather than
 * half-verified.
 */

import {
  cborBytes,
  cborMap,
  cborNumber,
  cborText,
  decodeCbor,
  encodeCbor,
  type CborValue,
} from "./cbor";
import {
  COSE_EDDSA,
  COSE_ES256,
  COSE_RS256,
  parseCoseKey,
  verifyCoseSignature,
  type CoseKey,
} from "./cose";

export type UserVerification = "required" | "preferred" | "discouraged";
export type AuthenticatorAttachment = "platform" | "cross-platform" | "any";

export interface PasskeyPolicy {
  userVerification: UserVerification;
  /**
   * `false` refuses credentials whose backup-eligibility flag is set, i.e. passkeys
   * that a platform may sync. It is a policy about where the private key lives, not
   * something this server can observe after the fact.
   */
  allowSyncedPasskeys: boolean;
  authenticatorAttachment: AuthenticatorAttachment;
}

export class WebAuthnError extends Error {
  constructor(
    /** A short, loggable reason. Routes answer 401 without echoing it. */
    readonly reason: string,
  ) {
    super(`webauthn: ${reason}`);
    this.name = "WebAuthnError";
  }
}

export interface RegistrationResponse {
  id: string;
  rawId: string;
  type: string;
  authenticatorAttachment?: string;
  response: {
    clientDataJSON: string;
    attestationObject: string;
    transports?: string[];
  };
}

export interface AssertionResponse {
  id: string;
  rawId: string;
  type: string;
  authenticatorAttachment?: string;
  response: {
    clientDataJSON: string;
    authenticatorData: string;
    signature: string;
    userHandle?: string;
  };
}

export interface VerifiedRegistration {
  credentialId: string;
  /** The COSE_Key bytes exactly as they arrived. */
  publicKey: Uint8Array;
  algorithm: number;
  counter: number;
  transports: string[];
}

export interface VerifiedAssertion {
  credentialId: string;
  counter: number;
  /** Present for discoverable credentials; the caller decides whether it matches. */
  userHandle?: Uint8Array;
}

const FLAG_UP = 0x01;
const FLAG_UV = 0x04;
const FLAG_BE = 0x08;
const FLAG_AT = 0x40;
const FLAG_ED = 0x80;
const RP_ID_HASH_BYTES = 32;
const TIMEOUT_MS = 120_000;
/** A challenge is one ceremony's; five minutes is longer than anyone takes. */
export const CHALLENGE_TTL_SECONDS = 300;

const ALGORITHMS = [COSE_ES256, COSE_RS256, COSE_EDDSA];

export function b64url(bytes: Uint8Array): string {
  return bytes.toBase64().replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function unb64url(value: string): Uint8Array | undefined {
  try {
    const standard = value.replace(/-/g, "+").replace(/_/g, "/");
    return Uint8Array.fromBase64(standard.padEnd(Math.ceil(standard.length / 4) * 4, "="));
  } catch {
    return undefined;
  }
}

export async function sha256(bytes: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>));
}

export function newChallenge(): Uint8Array {
  return crypto.getRandomValues(new Uint8Array(32));
}

/** The user handle is a stable, opaque function of the login. */
export async function userHandleFor(login: string): Promise<Uint8Array> {
  return sha256(new TextEncoder().encode(`korrekt:user:${login}`));
}

/** What a browser's `navigator.credentials.create()` should be given. */
export async function buildRegistrationOptions(input: {
  rpId: string;
  rpName: string;
  login: string;
  displayName?: string;
  challenge: string;
  policy: PasskeyPolicy;
  exclude: Array<{ id: string; transports?: string[] }>;
}): Promise<Record<string, unknown>> {
  const userHandle = await userHandleFor(input.login);
  return {
    publicKey: {
      challenge: input.challenge,
      rp: { id: input.rpId, name: input.rpName },
      user: {
        id: b64url(userHandle),
        name: input.login,
        displayName: input.displayName ?? input.login,
      },
      pubKeyCredParams: ALGORITHMS.map((alg) => ({ type: "public-key", alg })),
      timeout: TIMEOUT_MS,
      attestation: "none",
      authenticatorSelection: {
        userVerification: input.policy.userVerification,
        residentKey: "preferred",
        requireResidentKey: false,
        ...(input.policy.authenticatorAttachment !== "any"
          ? { authenticatorAttachment: input.policy.authenticatorAttachment }
          : {}),
      },
      excludeCredentials: input.exclude.map((credential) => ({
        type: "public-key",
        id: credential.id,
        ...(credential.transports && credential.transports.length > 0
          ? { transports: credential.transports }
          : {}),
      })),
    },
  };
}

/** What `navigator.credentials.get()` should be given. */
export function buildAssertionOptions(input: {
  rpId: string;
  challenge: string;
  login?: string;
  allow: Array<{ id: string; transports?: string[] }>;
  policy: PasskeyPolicy;
}): Record<string, unknown> {
  return {
    publicKey: {
      challenge: input.challenge,
      rpId: input.rpId,
      timeout: TIMEOUT_MS,
      userVerification: input.policy.userVerification,
      allowCredentials: input.allow.map((credential) => ({
        type: "public-key",
        id: credential.id,
        ...(credential.transports && credential.transports.length > 0
          ? { transports: credential.transports }
          : {}),
      })),
    },
  };
}

interface ClientData {
  type: string;
  challenge: string;
  origin: string;
  crossOrigin?: boolean;
}

function parseClientData(bytes: Uint8Array, expectedType: string): ClientData {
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

function sameOrigin(actual: string, expected: string): boolean {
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

function parseAuthenticatorData(bytes: Uint8Array, requireAttested: boolean): AuthenticatorData {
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

function checkCommon(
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

function timingSafeEqual(left: Uint8Array, right: Uint8Array): boolean {
  if (left.length !== right.length) return false;
  let difference = 0;
  for (let index = 0; index < left.length; index += 1) {
    difference |= (left[index] ?? 0) ^ (right[index] ?? 0);
  }
  return difference === 0;
}

/**
 * Verify a registration ceremony. `expected.challenge` is the one the server issued
 * and has already reserved; `origin` is the deployment's origin, never the request's.
 */
export async function verifyRegistration(input: {
  response: RegistrationResponse;
  expected: { challenge: string; origin: string; rpId: string };
  policy: PasskeyPolicy;
}): Promise<VerifiedRegistration> {
  const { response, expected, policy } = input;
  if (response.type !== "public-key") throw new WebAuthnError("credential_type");
  if (response.id === "" || response.rawId !== response.id) {
    throw new WebAuthnError("credential_id");
  }
  const rawId = unb64url(response.id);
  if (!rawId || rawId.length === 0 || rawId.length > 1023) {
    throw new WebAuthnError("credential_id");
  }

  const clientDataJSON = unb64url(response.response.clientDataJSON);
  const attestationObject = unb64url(response.response.attestationObject);
  if (!clientDataJSON || !attestationObject) throw new WebAuthnError("client_data");

  const clientData = parseClientData(clientDataJSON, "webauthn.create");
  if (clientData.challenge !== expected.challenge) throw new WebAuthnError("challenge");
  if (!sameOrigin(clientData.origin, expected.origin)) throw new WebAuthnError("origin");
  if (clientData.crossOrigin === true) throw new WebAuthnError("cross_origin");

  let attestation: Map<unknown, unknown>;
  try {
    attestation = cborMap(decodeCbor(attestationObject), "attestation object") as Map<
      unknown,
      unknown
    >;
  } catch {
    throw new WebAuthnError("attestation");
  }
  const fmt = typeof attestation.get("fmt") === "string" ? (attestation.get("fmt") as string) : "";
  const authData = attestation.get("authData");
  if (!(authData instanceof Uint8Array)) throw new WebAuthnError("attestation");
  if (fmt !== "none" && fmt !== "packed") throw new WebAuthnError("attestation_format");

  const rpIdHash = await sha256(new TextEncoder().encode(expected.rpId));
  const data = parseAuthenticatorData(authData, true);
  checkCommon(data, {
    rpIdHash,
    userVerification: policy.userVerification,
    allowSynced: policy.allowSyncedPasskeys,
  });

  const attested = data.attested;
  if (!attested) throw new WebAuthnError("attested_data_missing");
  if (!timingSafeEqual(attested.credentialId, rawId)) throw new WebAuthnError("credential_id");

  if (fmt === "packed") {
    const statement = attestation.get("attStmt");
    if (!(statement instanceof Map)) throw new WebAuthnError("attestation");
    // A chain would have to be verified against a root we do not have. Refusing is
    // the honest answer; self-attestation is checkable and is what most passkeys do.
    if (statement.has("x5c")) throw new WebAuthnError("attestation_chain_unsupported");
    const alg = cborNumber(statement.get("alg"), "attStmt alg");
    if (alg !== attested.key.alg) throw new WebAuthnError("attestation_algorithm");
    const signature = cborBytes(statement.get("sig"), "attStmt sig");
    const signed = new Uint8Array(authData.length + 32);
    signed.set(authData, 0);
    signed.set(await sha256(clientDataJSON), authData.length);
    if (!(await verifyCoseSignature(attested.key, signature, signed))) {
      throw new WebAuthnError("attestation_signature");
    }
  }

  if (
    policy.authenticatorAttachment !== "any" &&
    response.authenticatorAttachment !== undefined &&
    response.authenticatorAttachment !== policy.authenticatorAttachment
  ) {
    throw new WebAuthnError("authenticator_attachment");
  }

  return {
    credentialId: b64url(attested.credentialId),
    publicKey: attested.publicKey,
    algorithm: attested.key.alg,
    counter: data.counter,
    transports: (response.response.transports ?? []).filter(
      (entry): entry is string => typeof entry === "string" && entry.length < 40,
    ),
  };
}

/**
 * Check a signature over `authenticatorData || SHA-256(clientDataJSON)`. The stored
 * key is the authority; nothing in the response can choose a different algorithm.
 */
export async function verifyAssertion(input: {
  response: AssertionResponse;
  expected: {
    challenge: string;
    origin: string;
    rpId: string;
    publicKey: Uint8Array;
    counter: number;
  };
  policy: PasskeyPolicy;
}): Promise<VerifiedAssertion> {
  const { response, expected, policy } = input;
  if (response.type !== "public-key") throw new WebAuthnError("credential_type");
  const rawId = unb64url(response.id);
  if (!rawId || response.rawId !== response.id) throw new WebAuthnError("credential_id");

  const clientDataJSON = unb64url(response.response.clientDataJSON);
  const authenticatorData = unb64url(response.response.authenticatorData);
  const signature = unb64url(response.response.signature);
  if (!clientDataJSON || !authenticatorData || !signature) throw new WebAuthnError("client_data");

  const clientData = parseClientData(clientDataJSON, "webauthn.get");
  if (clientData.challenge !== expected.challenge) throw new WebAuthnError("challenge");
  if (!sameOrigin(clientData.origin, expected.origin)) throw new WebAuthnError("origin");
  if (clientData.crossOrigin === true) throw new WebAuthnError("cross_origin");

  const rpIdHash = await sha256(new TextEncoder().encode(expected.rpId));
  const data = parseAuthenticatorData(authenticatorData, false);
  checkCommon(data, {
    rpIdHash,
    userVerification: policy.userVerification,
    allowSynced: policy.allowSyncedPasskeys,
  });

  const signed = new Uint8Array(authenticatorData.length + 32);
  signed.set(authenticatorData, 0);
  signed.set(await sha256(clientDataJSON), authenticatorData.length);

  const key = parseCoseKey(expected.publicKey, 0).key;
  if (!(await verifyCoseSignature(key, signature, signed))) {
    throw new WebAuthnError("signature");
  }

  // A counter that goes backwards or repeats on a key that uses counters is the
  // documented clone signal. Authenticators that always report zero are exempt.
  if (expected.counter > 0 && data.counter > 0 && data.counter <= expected.counter) {
    throw new WebAuthnError("counter");
  }

  return {
    credentialId: b64url(rawId),
    counter: data.counter > 0 ? data.counter : expected.counter,
    ...(response.response.userHandle ? { userHandle: unb64url(response.response.userHandle) } : {}),
  };
}

/** Build an attestation object for a self-attested registration (tests and fixtures). */
export function selfAttestation(input: {
  authData: Uint8Array;
  algorithm: number;
  signature: Uint8Array;
}): Uint8Array {
  return encodeCbor(
    new Map<CborValue, CborValue>([
      ["fmt", "packed"],
      [
        "attStmt",
        new Map<CborValue, CborValue>([
          ["alg", input.algorithm],
          ["sig", input.signature],
        ]),
      ],
      ["authData", input.authData],
    ]),
  );
}

/** Build the fixed part of authenticator data, then the attested credential. */
export function authenticatorData(input: {
  rpIdHash: Uint8Array;
  counter: number;
  flags: { userPresent: boolean; userVerified: boolean; backupEligible?: boolean };
  attested?: { credentialId: Uint8Array; publicKey: Uint8Array };
}): Uint8Array {
  const flags =
    (input.flags.userPresent ? FLAG_UP : 0) |
    (input.flags.userVerified ? FLAG_UV : 0) |
    (input.flags.backupEligible ? FLAG_BE : 0) |
    (input.attested ? FLAG_AT : 0);
  const fixed = new Uint8Array(RP_ID_HASH_BYTES + 5 + (input.attested ? 16 + 2 : 0));
  fixed.set(input.rpIdHash, 0);
  fixed[RP_ID_HASH_BYTES] = flags;
  new DataView(fixed.buffer).setUint32(RP_ID_HASH_BYTES + 1, input.counter);
  if (!input.attested) return fixed;
  const credentialId = input.attested.credentialId;
  const lengthAt = RP_ID_HASH_BYTES + 5 + 16;
  fixed[lengthAt] = credentialId.length >> 8;
  fixed[lengthAt + 1] = credentialId.length & 0xff;
  return concat([fixed, credentialId, input.attested.publicKey]);
}

function concat(parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}
