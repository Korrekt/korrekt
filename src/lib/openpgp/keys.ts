import { dearmor } from "./armor";
import { OpenPgpError, type OpenPgpKey } from "./types";
import {
  TAG_PUBLIC_KEY,
  TAG_PUBLIC_SUBKEY,
  TAG_USER_ID,
  hex,
  mpi,
  packets,
  take,
  uint32,
  type Cursor,
} from "./packets";

/** The v4 fingerprint: SHA-1 over `0x99`, the body length, and the body itself. */
async function fingerprintV4(body: Uint8Array): Promise<string> {
  const framed = new Uint8Array(3 + body.length);
  framed[0] = 0x99;
  framed[1] = (body.length >> 8) & 0xff;
  framed[2] = body.length & 0xff;
  framed.set(body, 3);
  return hex(new Uint8Array(await crypto.subtle.digest("SHA-1", framed))).toUpperCase();
}

export async function publicKeyPacket(body: Uint8Array): Promise<Omit<OpenPgpKey, "userIds">> {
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
