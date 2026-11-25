/**
 * Verifying the two ceremonies (0003).
 *
 * What is checked is exactly what protects the account: the ceremony type, the challenge
 * we issued, the origin, the relying-party id hash, user presence and verification, the
 * signature from the registered public key, counter monotonicity, and the backup-eligible
 * flag when the policy forbids synced passkeys. Attestation formats accepted are `none`
 * and `packed` with self-attestation (no `x5c`). Anything that claims a certificate chain
 * is refused rather than half-verified.
 */

import { cborBytes, cborMap, cborNumber, decodeCbor } from "../cbor";
import { parseCoseKey, verifyCoseSignature } from "../cose";
import { b64url, sha256, timingSafeEqual, unb64url } from "./bytes";
import { checkCommon, parseAuthenticatorData, parseClientData, sameOrigin } from "./parse";
import type {
  AssertionResponse,
  PasskeyPolicy,
  RegistrationResponse,
  VerifiedAssertion,
  VerifiedRegistration,
} from "./types";
import { WebAuthnError } from "./types";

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
