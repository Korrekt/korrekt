/**
 * OpenPGP packets, just enough for git's `gpgsig`: a public key and a signature over the
 * commit text (0003 keeps identity hand-rolled, and 0086 keeps verification dependency-free).
 *
 * Only what a signed commit uses is decoded — public key packets, public subkeys and v4
 * signature packets over binary data with RSA or Ed25519 — because that is what `git commit
 * -S` produces against a modern key. Everything else (secret keys, key signatures over user
 * ids, compressed or one-pass signatures, v3 packets) is skipped rather than guessed at: a
 * packet this does not understand simply contributes no candidate key, and a signature over
 * it fails closed.
 */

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

const TAG_SIGNATURE = 2;
const TAG_PUBLIC_KEY = 6;
const TAG_PUBLIC_SUBKEY = 14;
const TAG_USER_ID = 13;

const HASHES: Record<number, string> = {
  2: "SHA-1",
  8: "SHA-256",
  9: "SHA-384",
  10: "SHA-512",
  11: "SHA-224",
};

/** Armor decoding: the base64 between the headers and the CRC line. */
export function dearmor(armored: string): Uint8Array {
  const lines = armored.replace(/\r\n/g, "\n").split("\n");
  const body: string[] = [];
  let inBody = false;
  for (const line of lines) {
    const text = line.trim();
    if (!text) {
      // The blank line ends the armor headers and starts the data.
      if (!inBody && body.length === 0) continue;
      if (!inBody) inBody = true;
      continue;
    }
    if (text.startsWith("-----")) {
      if (inBody) break;
      inBody = true;
      continue;
    }
    if (!inBody) continue;
    // The CRC24 line is `=abcd`; the base64 body never starts with `=`.
    if (text.startsWith("=")) break;
    body.push(text);
  }
  if (body.length === 0) throw new OpenPgpError("the armored block has no data");
  try {
    return Uint8Array.fromBase64(body.join(""));
  } catch {
    throw new OpenPgpError("the armored block is not base64");
  }
}

type Cursor = { bytes: Uint8Array; at: number };

function take(cursor: Cursor, length: number): Uint8Array {
  if (cursor.at + length > cursor.bytes.length) {
    throw new OpenPgpError("the packet runs past the end of the data");
  }
  const slice = cursor.bytes.subarray(cursor.at, cursor.at + length);
  cursor.at += length;
  return slice;
}

function uint16(cursor: Cursor): number {
  const bytes = take(cursor, 2);
  return ((bytes[0] as number) << 8) | (bytes[1] as number);
}

function uint32(cursor: Cursor): number {
  const bytes = take(cursor, 4);
  return (
    ((bytes[0] as number) << 24) |
    ((bytes[1] as number) << 16) |
    ((bytes[2] as number) << 8) |
    (bytes[3] as number)
  );
}

/** An OpenPGP multi-precision integer: a bit count, then that many bits, big-endian. */
function mpi(cursor: Cursor): Uint8Array {
  const bits = uint16(cursor);
  const length = Math.ceil(bits / 8);
  return take(cursor, length);
}

type Packet = { tag: number; body: Uint8Array };

function packets(bytes: Uint8Array): Packet[] {
  const cursor: Cursor = { bytes, at: 0 };
  const out: Packet[] = [];
  while (cursor.at < bytes.length) {
    const head = take(cursor, 1)[0] as number;
    if ((head & 0x80) === 0) throw new OpenPgpError("a packet header lacks its tag bit");
    let tag: number;
    let length: number;
    if ((head & 0x40) !== 0) {
      // New-format header: the length is one, two or five bytes, or to the end.
      tag = head & 0x3f;
      const first = take(cursor, 1)[0] as number;
      if (first < 192) length = first;
      else if (first < 224) {
        const second = take(cursor, 1)[0] as number;
        length = ((first - 192) << 8) + second + 192;
      } else if (first === 255) length = uint32(cursor);
      else length = bytes.length - cursor.at;
    } else {
      tag = (head >> 2) & 0x0f;
      const kind = head & 0x03;
      if (kind === 0) length = take(cursor, 1)[0] as number;
      else if (kind === 1) length = uint16(cursor);
      else if (kind === 2) length = uint32(cursor);
      else length = bytes.length - cursor.at;
    }
    out.push({ tag, body: take(cursor, length) });
  }
  return out;
}

function hex(bytes: Uint8Array): string {
  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** The v4 fingerprint: SHA-1 over `0x99`, the body length, and the body itself. */
async function fingerprintV4(body: Uint8Array): Promise<string> {
  const framed = new Uint8Array(3 + body.length);
  framed[0] = 0x99;
  framed[1] = (body.length >> 8) & 0xff;
  framed[2] = body.length & 0xff;
  framed.set(body, 3);
  return hex(new Uint8Array(await crypto.subtle.digest("SHA-1", framed))).toUpperCase();
}

async function publicKeyPacket(body: Uint8Array): Promise<Omit<OpenPgpKey, "userIds">> {
  const cursor: Cursor = { bytes: body, at: 0 };
  const version = take(cursor, 1)[0] as number;
  if (version !== 4) throw new OpenPgpError(`a v${version} key packet is not read`);
  const createdAt = uint32(cursor);
  const algorithm = take(cursor, 1)[0] as number;
  const fingerprint = await fingerprintV4(body);
  const keyId = fingerprint.slice(-16);

  if (algorithm === 1 || algorithm === 2 || algorithm === 3) {
    const modulus = mpi(cursor);
    const exponent = mpi(cursor);
    return { keyId, fingerprint, createdAt, rsa: { modulus, exponent } };
  }
  if (algorithm === 22) {
    const oidLength = take(cursor, 1)[0] as number;
    const oid = take(cursor, oidLength);
    // 1.3.6.1.4.1.11591.15.1 is Ed25519; the point is an MPI with a 0x40 prefix byte.
    if (hex(oid) !== "2b06010401da470f01") return { keyId, fingerprint, createdAt };
    const point = mpi(cursor);
    const raw = point[0] === 0x40 ? point.subarray(1) : point;
    if (raw.length !== 32) throw new OpenPgpError("an Ed25519 point is 32 bytes");
    return { keyId, fingerprint, createdAt, ed25519: new Uint8Array(raw) };
  }
  return { keyId, fingerprint, createdAt };
}

/**
 * Every key in an armored block: the primary key and its subkeys, each with the user ids
 * that follow it. A signature may name a subkey rather than the primary, which is what
 * `gpg --quick-gen-key` produces for a signing subkey.
 */
export async function parseOpenPgpPublicKeys(armored: string): Promise<OpenPgpKey[]> {
  const keys: OpenPgpKey[] = [];
  for (const packet of packets(dearmor(armored))) {
    if (packet.tag === TAG_PUBLIC_KEY || packet.tag === TAG_PUBLIC_SUBKEY) {
      keys.push({ ...(await publicKeyPacket(packet.body)), userIds: [] });
      continue;
    }
    if (packet.tag === TAG_USER_ID) {
      const current = keys[keys.length - 1];
      if (current) current.userIds.push(new TextDecoder().decode(packet.body).trim());
    }
  }
  if (keys.length === 0) throw new OpenPgpError("the block contains no public key");
  return keys;
}

type SignaturePacket = {
  signatureType: number;
  publicKeyAlgorithm: number;
  hashAlgorithm: string;
  hashed: Uint8Array;
  issuer?: string;
  issuedAt?: number;
  mpis: Uint8Array[];
};

function subpackets(bytes: Uint8Array): Array<{ type: number; body: Uint8Array }> {
  const cursor: Cursor = { bytes, at: 0 };
  const out: Array<{ type: number; body: Uint8Array }> = [];
  while (cursor.at < bytes.length) {
    const first = take(cursor, 1)[0] as number;
    let length: number;
    if (first < 192) length = first;
    else if (first < 255) {
      const second = take(cursor, 1)[0] as number;
      length = ((first - 192) << 8) + second + 192;
    } else length = uint32(cursor);
    if (length === 0) continue;
    const type = take(cursor, 1)[0] as number;
    out.push({ type: type & 0x7f, body: take(cursor, length - 1) });
  }
  return out;
}

function signaturePacket(body: Uint8Array): SignaturePacket {
  const cursor: Cursor = { bytes: body, at: 0 };
  const version = take(cursor, 1)[0] as number;
  if (version !== 4) throw new OpenPgpError(`a v${version} signature is not read`);
  const signatureType = take(cursor, 1)[0] as number;
  const publicKeyAlgorithm = take(cursor, 1)[0] as number;
  const hashAlgorithm = HASHES[take(cursor, 1)[0] as number];
  if (!hashAlgorithm) throw new OpenPgpError("the signature uses a hash this does not read");

  const hashedLength = uint16(cursor);
  const hashed = take(cursor, hashedLength);
  // The hashed area is everything a verifier must hash, so it is the packet from its
  // version byte through the end of its hashed subpackets — kept as the bytes it arrived as.
  const hashedArea = body.subarray(0, 6 + hashedLength);

  const unhashedLength = uint16(cursor);
  const unhashed = take(cursor, unhashedLength);
  take(cursor, 2); // the leftmost hash bits, a display shortcut only
  const mpis: Uint8Array[] = [];
  while (cursor.at < body.length) mpis.push(mpi(cursor));

  let issuer: string | undefined;
  let issuedAt: number | undefined;
  for (const subpacket of [...subpackets(hashed), ...subpackets(unhashed)]) {
    // 16 is the issuer key id, 33 the issuer fingerprint; the fingerprint wins because a
    // key id is a suffix and two keys can share one.
    if (subpacket.type === 16 && subpacket.body.length === 8) {
      issuer = hex(subpacket.body).toUpperCase();
    }
    if (subpacket.type === 33 && subpacket.body.length >= 21 && subpacket.body[0] === 4) {
      issuer = hex(subpacket.body.subarray(1, 21)).toUpperCase().slice(-16);
    }
    if (subpacket.type === 2 && subpacket.body.length === 4) {
      const bytes = subpacket.body;
      issuedAt =
        ((bytes[0] as number) << 24) |
        ((bytes[1] as number) << 16) |
        ((bytes[2] as number) << 8) |
        (bytes[3] as number);
    }
  }

  return {
    signatureType,
    publicKeyAlgorithm,
    hashAlgorithm,
    hashed: hashedArea,
    issuer,
    issuedAt,
    mpis,
  };
}

export type SignatureVerdict =
  | { valid: true; keyId: string }
  | { valid: false; reason: "unreadable" | "unsupported" | "no_key" | "bad_signature" };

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
