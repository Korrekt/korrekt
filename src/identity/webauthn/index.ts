/**
 * WebAuthn registration and assertion verification, over `crypto.subtle` (0003).
 *
 * No library and no attestation trust: Korrekt is a self-hosted forge, not an
 * authenticator vendor, and a certificate chain it cannot name proves nothing.
 * Split into the shapes, the primitives, the option builders, the parsers, the two
 * verifications and the fixture builders; this barrel is the module callers import.
 */

export {
  b64url,
  CHALLENGE_TTL_SECONDS,
  newChallenge,
  sha256,
  unb64url,
  userHandleFor,
} from "./bytes";
export { authenticatorData, selfAttestation } from "./fixtures";
export { buildAssertionOptions, buildRegistrationOptions } from "./options";
export type {
  AssertionResponse,
  AuthenticatorAttachment,
  PasskeyPolicy,
  RegistrationResponse,
  UserVerification,
  VerifiedAssertion,
  VerifiedRegistration,
} from "./types";
export { WebAuthnError } from "./types";
export { verifyAssertion, verifyRegistration } from "./verify";
