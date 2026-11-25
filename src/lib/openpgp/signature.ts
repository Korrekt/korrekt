import { OpenPgpError } from "./types";
import { hex, mpi, take, uint16, uint32, type Cursor } from "./packets";

const HASHES: Record<number, string> = {
  2: "SHA-1",
  8: "SHA-256",
  9: "SHA-384",
  10: "SHA-512",
  11: "SHA-224",
};

export type SignaturePacket = {
  signatureType: number;
  publicKeyAlgorithm: number;
  hashAlgorithm: string;
  hashed: Uint8Array;
  issuer?: string;
  issuedAt?: number;
  mpis: Uint8Array[];
};

export function subpackets(bytes: Uint8Array): Array<{ type: number; body: Uint8Array }> {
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

export function signaturePacket(body: Uint8Array): SignaturePacket {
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
