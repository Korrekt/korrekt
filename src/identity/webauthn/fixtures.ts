/** Builders for self-attested registrations and authenticator data (tests and fixtures). */

import { encodeCbor, type CborValue } from "../cbor";
import { FLAG_AT, FLAG_BE, FLAG_UP, FLAG_UV, RP_ID_HASH_BYTES } from "./bytes";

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

export function concat(parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}
