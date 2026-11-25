import { OpenPgpError } from "./types";

export const TAG_SIGNATURE = 2;
export const TAG_PUBLIC_KEY = 6;
export const TAG_PUBLIC_SUBKEY = 14;
export const TAG_USER_ID = 13;

export type Cursor = { bytes: Uint8Array; at: number };

export function take(cursor: Cursor, length: number): Uint8Array {
  if (cursor.at + length > cursor.bytes.length) {
    throw new OpenPgpError("the packet runs past the end of the data");
  }
  const slice = cursor.bytes.subarray(cursor.at, cursor.at + length);
  cursor.at += length;
  return slice;
}

export function uint16(cursor: Cursor): number {
  const bytes = take(cursor, 2);
  return ((bytes[0] as number) << 8) | (bytes[1] as number);
}

export function uint32(cursor: Cursor): number {
  const bytes = take(cursor, 4);
  return (
    ((bytes[0] as number) << 24) |
    ((bytes[1] as number) << 16) |
    ((bytes[2] as number) << 8) |
    (bytes[3] as number)
  );
}

/** An OpenPGP multi-precision integer: a bit count, then that many bits, big-endian. */
export function mpi(cursor: Cursor): Uint8Array {
  const bits = uint16(cursor);
  const length = Math.ceil(bits / 8);
  return take(cursor, length);
}

type Packet = { tag: number; body: Uint8Array };

export function packets(bytes: Uint8Array): Packet[] {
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

export function hex(bytes: Uint8Array): string {
  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}
