/** The shapes a WebAuthn ceremony exchanges, and the one error it raises (0003). */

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
