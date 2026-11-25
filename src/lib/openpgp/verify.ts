import { dearmor } from "./armor";
import { TAG_SIGNATURE, packets } from "./packets";
import { signaturePacket, type SignaturePacket } from "./signature";
import type { OpenPgpKey, SignatureVerdict } from "./types";

function concat(...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

/** Left-pad to the modulus or scalar size: an MPI drops the leading zero bytes it means. */
function pad(bytes: Uint8Array, length: number): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(length);
  const tail = bytes.length >= length ? bytes.subarray(bytes.length - length) : bytes;
  out.set(tail, length - tail.length);
  return out;
}

async function verifyRsa(
  key: OpenPgpKey,
  hash: string,
  payload: Uint8Array<ArrayBuffer>,
  signature: Uint8Array,
): Promise<boolean> {
  if (!key.rsa) return false;
  const imported = await crypto.subtle.importKey(
    "jwk",
    {
      kty: "RSA",
      n: Uint8Array.from(key.rsa.modulus).toBase64({ alphabet: "base64url", omitPadding: true }),
      e: Uint8Array.from(key.rsa.exponent).toBase64({ alphabet: "base64url", omitPadding: true }),
    },
    { name: "RSASSA-PKCS1-v1_5", hash },
    false,
    ["verify"],
  );
  return crypto.subtle.verify(
    { name: "RSASSA-PKCS1-v1_5" },
    imported,
    pad(signature, key.rsa.modulus.length),
    payload,
  );
}

async function verifyEd25519(
  key: OpenPgpKey,
  payload: Uint8Array<ArrayBuffer>,
  signature: [Uint8Array, Uint8Array],
): Promise<boolean> {
  if (!key.ed25519) return false;
  const imported = await crypto.subtle.importKey(
    "raw",
    Uint8Array.from(key.ed25519),
    { name: "Ed25519" },
    false,
    ["verify"],
  );
  const r = pad(signature[0], 32);
  const s = pad(signature[1], 32);
  const joined = concat(r, s);
  return crypto.subtle.verify({ name: "Ed25519" }, imported, joined, payload);
}

/**
 * Verify one armored signature over `payload` against every candidate key.
 *
 * The signature covers the payload plus its own hashed area and a trailer, so the bytes
 * hashed here are the bytes the signer hashed — the packet as it arrived, not a re-encoded
 * copy (the same reason the hook path reads its body once).
 */
export async function verifyOpenPgpSignature(input: {
  signature: string;
  payload: Uint8Array;
  keys: OpenPgpKey[];
}): Promise<SignatureVerdict> {
  let packet: SignaturePacket;
  try {
    const found = packets(dearmor(input.signature)).find(
      (candidate) => candidate.tag === TAG_SIGNATURE,
    );
    if (!found) return { valid: false, reason: "unreadable" };
    packet = signaturePacket(found.body);
  } catch {
    return { valid: false, reason: "unreadable" };
  }
  // 0x00 is a signature over binary data, which is what git makes.
  if (packet.signatureType !== 0x00) return { valid: false, reason: "unsupported" };

  const trailer = new Uint8Array(6);
  trailer[0] = 0x04;
  trailer[1] = 0xff;
  const length = packet.hashed.length;
  trailer[2] = (length >>> 24) & 0xff;
  trailer[3] = (length >>> 16) & 0xff;
  trailer[4] = (length >>> 8) & 0xff;
  trailer[5] = length & 0xff;
  const signed = concat(input.payload, packet.hashed, trailer);

  const candidates = packet.issuer
    ? input.keys.filter((key) => key.keyId === packet.issuer)
    : input.keys;
  if (candidates.length === 0) return { valid: false, reason: "no_key" };

  for (const key of candidates) {
    let ok = false;
    try {
      if (packet.publicKeyAlgorithm === 1 && packet.mpis.length === 1) {
        // RSASSA-PKCS1-v1_5 hashes what it is given, and an OpenPGP RSA signature covers
        // the padded DigestInfo of that hash: hand it the signed bytes, never the digest.
        ok = await verifyRsa(key, packet.hashAlgorithm, signed, packet.mpis[0]!);
      } else if (packet.publicKeyAlgorithm === 22 && packet.mpis.length === 2) {
        // EdDSA signs the digest itself, so the two algorithms take different inputs.
        const digest = new Uint8Array(await crypto.subtle.digest(packet.hashAlgorithm, signed));
        ok = await verifyEd25519(key, digest, [packet.mpis[0]!, packet.mpis[1]!]);
      }
    } catch {
      ok = false;
    }
    if (ok) return { valid: true, keyId: key.keyId };
  }
  return { valid: false, reason: "bad_signature" };
}
