/** Base64url, hashing, the authenticator flags and the algorithm list a ceremony names. */

import { COSE_EDDSA, COSE_ES256, COSE_RS256 } from "../cose";

export const FLAG_UP = 0x01;
export const FLAG_UV = 0x04;
export const FLAG_BE = 0x08;
export const FLAG_AT = 0x40;
export const FLAG_ED = 0x80;
export const RP_ID_HASH_BYTES = 32;
export const TIMEOUT_MS = 120_000;
/** A challenge is one ceremony's; five minutes is longer than anyone takes. */
export const CHALLENGE_TTL_SECONDS = 300;

export const ALGORITHMS = [COSE_ES256, COSE_RS256, COSE_EDDSA];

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

export function timingSafeEqual(left: Uint8Array, right: Uint8Array): boolean {
  if (left.length !== right.length) return false;
  let difference = 0;
  for (let index = 0; index < left.length; index += 1) {
    difference |= (left[index] ?? 0) ^ (right[index] ?? 0);
  }
  return difference === 0;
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
