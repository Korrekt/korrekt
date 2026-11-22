/**
 * COSE public keys and signature verification (WebAuthn, 0003).
 *
 * The key arrives inside the registration response and is the only thing later
 * assertions are checked against. It is parsed strictly, and the algorithm is
 * taken from the key rather than from anything the client says separately: a
 * caller who could pick the algorithm could pick one it can forge, the same
 * mistake rule 8 forbids for hook signatures.
 */

import { cborBytes, cborMap, cborNumber, decodeCborAt } from "./cbor";

export const COSE_ES256 = -7;
export const COSE_EDDSA = -8;
export const COSE_RS256 = -257;

export const SUPPORTED_ALGORITHMS = [COSE_ES256, COSE_RS256, COSE_EDDSA] as const;

export interface CoseKey {
  kty: number;
  alg: number;
  /** EC2: 1 = P-256. OKP: 6 = Ed25519. */
  crv?: number;
  x?: Uint8Array;
  y?: Uint8Array;
  n?: Uint8Array;
  e?: Uint8Array;
}

const KTY_OKP = 1;
const KTY_EC2 = 2;
const KTY_RSA = 3;
const CRV_P256 = 1;
const CRV_ED25519 = 6;

function text(value: Uint8Array): string {
  return value.toBase64().replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/**
 * Parse the COSE_Key item that begins at `offset` in `authData` and report how many
 * bytes it consumed. The raw bytes are what gets stored, so a later verification
 * imports the same document that was registered.
 */
export function parseCoseKey(
  authData: Uint8Array,
  offset: number,
): { key: CoseKey; bytes: Uint8Array; offset: number } {
  let decoded: ReturnType<typeof decodeCborAt>;
  try {
    decoded = decodeCborAt(authData, offset);
  } catch (error) {
    throw new CoseKeyError(error instanceof Error ? error.message : "unreadable cose key");
  }
  const map = cborMap(decoded.value, "cose key");
  const key: CoseKey = {
    kty: cborNumber(map.get(1), "cose kty"),
    alg: cborNumber(map.get(3), "cose alg"),
  };
  if (map.has(-1)) key.crv = cborNumber(map.get(-1), "cose crv");
  if (map.has(-2)) key.x = cborBytes(map.get(-2), "cose x");
  if (map.has(-3)) key.y = cborBytes(map.get(-3), "cose y");
  if (key.kty === KTY_RSA) {
    key.n = cborBytes(map.get(-1), "cose n");
    key.e = cborBytes(map.get(-2), "cose e");
  }
  validate(key);
  return { key, bytes: authData.subarray(offset, decoded.offset), offset: decoded.offset };
}

export class CoseKeyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CoseKeyError";
  }
}

/** The algorithm must be one we can check, and the key must be the right shape for it. */
export function validate(key: CoseKey): void {
  if (!(SUPPORTED_ALGORITHMS as readonly number[]).includes(key.alg)) {
    throw new CoseKeyError(`unsupported cose algorithm ${key.alg}`);
  }
  if (key.alg === COSE_ES256) {
    if (key.kty !== KTY_EC2 || key.crv !== CRV_P256) {
      throw new CoseKeyError("ES256 key is not an EC2 P-256 key");
    }
    if (key.x?.length !== 32 || key.y?.length !== 32) {
      throw new CoseKeyError("ES256 key has the wrong coordinate length");
    }
    return;
  }
  if (key.alg === COSE_EDDSA) {
    if (key.kty !== KTY_OKP || key.crv !== CRV_ED25519 || key.x?.length !== 32) {
      throw new CoseKeyError("EdDSA key is not an Ed25519 key");
    }
    return;
  }
  if (key.kty !== KTY_RSA || !key.n || !key.e) {
    throw new CoseKeyError("RS256 key is not an RSA key");
  }
  if (key.n.length === 0 || key.e.length === 0) {
    throw new CoseKeyError("RS256 key is missing its modulus or exponent");
  }
}

/** Import a parsed key for `crypto.subtle.verify`. */
export async function importCoseKey(key: CoseKey): Promise<CryptoKey> {
  validate(key);
  const b64 = (bytes: Uint8Array) => text(bytes);

  if (key.alg === COSE_ES256) {
    return crypto.subtle.importKey(
      "jwk",
      { kty: "EC", crv: "P-256", x: b64(key.x as Uint8Array), y: b64(key.y as Uint8Array) },
      { name: "ECDSA", namedCurve: "P-256" },
      false,
      ["verify"],
    );
  }
  if (key.alg === COSE_EDDSA) {
    return crypto.subtle.importKey(
      "jwk",
      { kty: "OKP", crv: "Ed25519", x: b64(key.x as Uint8Array) },
      { name: "Ed25519" },
      false,
      ["verify"],
    );
  }
  return crypto.subtle.importKey(
    "jwk",
    { kty: "RSA", n: b64(key.n as Uint8Array), e: b64(key.e as Uint8Array) },
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["verify"],
  );
}

/**
 * WebCrypto signs ECDSA as `r || s`; WebAuthn carries a DER `SEQUENCE` of two
 * integers. The parser is the strict one from the spec, and it refuses lengths it
 * cannot reconcile with P-256 rather than trusting a signature that decoded by
 * coincidence.
 */
export function derToRaw(signature: Uint8Array): Uint8Array | undefined {
  if (signature.length < 8 || signature[0] !== 0x30) return undefined;
  let offset = 2;
  if ((signature[1] ?? 0) & 0x80) {
    const lengthBytes = (signature[1] ?? 0) & 0x7f;
    if (lengthBytes === 0 || lengthBytes > 2) return undefined;
    offset = 2 + lengthBytes;
  }
  if (offset >= signature.length || signature[offset] !== 0x02) return undefined;
  const rLength = signature[offset + 1] ?? 0;
  const rStart = offset + 2;
  if (rLength === 0 || rStart + rLength >= signature.length) return undefined;
  if (signature[rStart + rLength] !== 0x02) return undefined;
  const sLength = signature[rStart + rLength + 1] ?? 0;
  const sStart = rStart + rLength + 2;
  if (sStart + sLength !== signature.length) return undefined;

  const r = signature.subarray(rStart, rStart + rLength);
  const s = signature.subarray(sStart, sStart + sLength);
  const raw = new Uint8Array(64);
  raw.set(stripLeadingZeros(r, 32), 0);
  raw.set(stripLeadingZeros(s, 32), 32);
  return raw;
}

function stripLeadingZeros(value: Uint8Array, width: number): Uint8Array {
  let start = 0;
  while (start < value.length - width && value[start] === 0) start += 1;
  const trimmed = value.subarray(start);
  if (trimmed.length === width) return trimmed;
  if (trimmed.length > width) throw new CoseKeyError("ECDSA integer longer than the curve");
  const padded = new Uint8Array(width);
  padded.set(trimmed, width - trimmed.length);
  return padded;
}

/** Verify `signature` over `data` with the key the credential registered. */
export async function verifyCoseSignature(
  key: CoseKey,
  signature: Uint8Array,
  data: Uint8Array,
): Promise<boolean> {
  const imported = await importCoseKey(key);
  if (key.alg === COSE_ES256) {
    const raw = signature.length === 64 ? signature : derToRaw(signature);
    if (!raw) return false;
    return crypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-256" },
      imported,
      raw as Uint8Array<ArrayBuffer>,
      data as Uint8Array<ArrayBuffer>,
    );
  }
  if (key.alg === COSE_EDDSA) {
    return crypto.subtle.verify(
      { name: "Ed25519" },
      imported,
      signature as Uint8Array<ArrayBuffer>,
      data as Uint8Array<ArrayBuffer>,
    );
  }
  return crypto.subtle.verify(
    { name: "RSASSA-PKCS1-v1_5" },
    imported,
    signature as Uint8Array<ArrayBuffer>,
    data as Uint8Array<ArrayBuffer>,
  );
}
