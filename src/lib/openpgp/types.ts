/** A candidate verification key: the parts of the packet a signature check needs. */
export type OpenPgpKey = {
  /** The last eight bytes of the fingerprint, as GnuPG prints it (`C73CF988C014AADE`). */
  keyId: string;
  /** The v4 fingerprint, uppercase hex. */
  fingerprint: string;
  createdAt: number;
  /** The user ids that follow this key packet, for display. */
  userIds: string[];
  rsa?: { modulus: Uint8Array; exponent: Uint8Array };
  ed25519?: Uint8Array;
};

export class OpenPgpError extends Error {}

export type SignatureVerdict =
  | { valid: true; keyId: string }
  | { valid: false; reason: "unreadable" | "unsupported" | "no_key" | "bad_signature" };
