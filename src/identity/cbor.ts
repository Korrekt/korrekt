/**
 * The smallest CBOR reader WebAuthn needs (0003).
 *
 * Attestation objects and COSE keys are CBOR maps of integers, byte strings and
 * arrays. Bun ships no CBOR decoder and the dependency budget is deliberate, so
 * this covers exactly the definite-length subset WebAuthn requires. Indefinite
 * lengths, tags other than the ones we can skip, and anything malformed are
 * refused rather than guessed at: a permissive decoder in a signature check is a
 * way to make two implementations disagree about the signed bytes.
 */

export class CborError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CborError";
  }
}

export type CborValue =
  | number
  | bigint
  | Uint8Array
  | string
  | boolean
  | null
  | CborValue[]
  | Map<CborValue, CborValue>;

export interface CborRead {
  value: CborValue;
  /** Offset immediately after the item, so a caller can slice the raw bytes. */
  offset: number;
}

function needles(bytes: Uint8Array, offset: number, count: number): Uint8Array {
  if (offset + count > bytes.length) throw new CborError("truncated cbor item");
  return bytes.subarray(offset, offset + count);
}

function lengthOf(bytes: Uint8Array, offset: number, info: number): CborRead {
  if (info < 24) return { value: info, offset };
  if (info === 24) return { value: needles(bytes, offset, 1)[0] ?? 0, offset: offset + 1 };
  if (info === 25) {
    const slice = needles(bytes, offset, 2);
    return { value: ((slice[0] ?? 0) << 8) | (slice[1] ?? 0), offset: offset + 2 };
  }
  if (info === 26) {
    const slice = needles(bytes, offset, 4);
    return {
      value:
        (slice[0] ?? 0) * 0x1000000 +
        ((slice[1] ?? 0) << 16) +
        ((slice[2] ?? 0) << 8) +
        (slice[3] ?? 0),
      offset: offset + 4,
    };
  }
  if (info === 27) {
    const slice = needles(bytes, offset, 8);
    let value = 0n;
    for (const byte of slice) value = (value << 8n) | BigInt(byte);
    return { value, offset: offset + 8 };
  }
  throw new CborError("indefinite or reserved cbor length");
}

function readItem(bytes: Uint8Array, offset: number, depth: number): CborRead {
  if (depth > 16) throw new CborError("cbor nesting too deep");
  const head = needles(bytes, offset, 1)[0] ?? 0;
  const major = head >> 5;
  const info = head & 0x1f;
  const at = offset + 1;

  if (major === 7) {
    if (info === 20) return { value: false, offset: at };
    if (info === 21) return { value: true, offset: at };
    if (info === 22) return { value: null, offset: at };
    // A float is not part of any WebAuthn field we read, but decoding it keeps the
    // reader honest about the item's length instead of leaving the offset adrift.
    if (info === 25 || info === 26 || info === 27) {
      const size = info === 25 ? 2 : info === 26 ? 4 : 8;
      const raw = needles(bytes, at, size);
      const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
      const value =
        info === 25
          ? halfToNumber(view.getUint16(0))
          : info === 26
            ? view.getFloat32(0)
            : view.getFloat64(0);
      return { value, offset: at + size };
    }
    throw new CborError("unsupported cbor simple value");
  }

  const length = lengthOf(bytes, at, info);
  const size = Number(length.value);

  if (major === 0) return { value: size, offset: length.offset };
  if (major === 1) return { value: -1 - size, offset: length.offset };
  if (major === 2) {
    const start = length.offset;
    return { value: needles(bytes, start, size), offset: start + size };
  }
  if (major === 3) {
    const start = length.offset;
    const raw = needles(bytes, start, size);
    return {
      value: new TextDecoder("utf-8", { fatal: true }).decode(raw),
      offset: start + size,
    };
  }
  if (major === 4) {
    const items: CborValue[] = [];
    let cursor = length.offset;
    for (let index = 0; index < size; index += 1) {
      const item = readItem(bytes, cursor, depth + 1);
      items.push(item.value);
      cursor = item.offset;
    }
    return { value: items, offset: cursor };
  }
  if (major === 5) {
    const entries = new Map<CborValue, CborValue>();
    let cursor = length.offset;
    for (let index = 0; index < size; index += 1) {
      const key = readItem(bytes, cursor, depth + 1);
      const value = readItem(bytes, key.offset, depth + 1);
      entries.set(key.value, value.value);
      cursor = value.offset;
    }
    return { value: entries, offset: cursor };
  }
  if (major === 6) {
    // Tags carry no meaning for the fields we read; skipping one keeps offsets right.
    return readItem(bytes, length.offset, depth + 1);
  }
  throw new CborError("unsupported cbor major type");
}

function halfToNumber(bits: number): number {
  const sign = bits & 0x8000 ? -1 : 1;
  const exponent = (bits >> 10) & 0x1f;
  const fraction = bits & 0x3ff;
  if (exponent === 0) return sign * 2 ** -14 * (fraction / 1024);
  if (exponent === 0x1f) return fraction === 0 ? sign * Infinity : Number.NaN;
  return sign * 2 ** (exponent - 15) * (1 + fraction / 1024);
}

/** Decode one item at `offset`; the second half of the offset contract. */
export function decodeCborAt(bytes: Uint8Array, offset = 0): CborRead {
  return readItem(bytes, offset, 0);
}

/** Decode a whole buffer that must contain exactly one item. */
export function decodeCbor(bytes: Uint8Array): CborValue {
  const read = readItem(bytes, 0, 0);
  if (read.offset !== bytes.length) throw new CborError("trailing bytes after cbor item");
  return read.value;
}

/** Attestation objects and COSE keys are maps; anything else is the wrong shape. */
export function cborMap(value: CborValue, what: string): Map<CborValue, CborValue> {
  if (!(value instanceof Map)) throw new CborError(`${what} is not a cbor map`);
  return value;
}

export function cborBytes(value: CborValue | undefined, what: string): Uint8Array {
  if (!(value instanceof Uint8Array)) throw new CborError(`${what} is not a byte string`);
  return value;
}

export function cborText(value: CborValue | undefined, what: string): string {
  if (typeof value !== "string") throw new CborError(`${what} is not a text string`);
  return value;
}

export function cborNumber(value: CborValue | undefined, what: string): number {
  if (typeof value === "bigint") return Number(value);
  if (typeof value !== "number") throw new CborError(`${what} is not a number`);
  return value;
}

/**
 * Write the definite-length subset. Only tests need this (to build an attestation
 * object and a COSE key), but keeping it beside the reader means a round trip is
 * checked against the same understanding of the format.
 */
function head(major: number, length: number): Uint8Array {
  if (length < 24) return new Uint8Array([(major << 5) | length]);
  if (length < 0x100) return new Uint8Array([(major << 5) | 24, length]);
  if (length < 0x10000) {
    return new Uint8Array([(major << 5) | 25, length >> 8, length & 0xff]);
  }
  if (length < 0x100000000) {
    return new Uint8Array([
      (major << 5) | 26,
      (length >>> 24) & 0xff,
      (length >>> 16) & 0xff,
      (length >>> 8) & 0xff,
      length & 0xff,
    ]);
  }
  throw new CborError("int too large to encode");
}

function join(parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

export function encodeCbor(value: CborValue): Uint8Array {
  if (typeof value === "number") {
    if (value >= 0) return head(0, value);
    return head(1, -1 - value);
  }
  if (typeof value === "bigint") {
    if (value >= 0n) return head(0, Number(value));
    return head(1, Number(-1n - value));
  }
  if (typeof value === "string") {
    const bytes = new TextEncoder().encode(value);
    return join([head(3, bytes.length), bytes]);
  }
  if (value instanceof Uint8Array) {
    return join([head(2, value.length), value]);
  }
  if (typeof value === "boolean") return new Uint8Array([value ? 0xf5 : 0xf4]);
  if (value === null) return new Uint8Array([0xf6]);
  if (Array.isArray(value)) {
    return join([head(4, value.length), ...value.map(encodeCbor)]);
  }
  if (!(value instanceof Map)) {
    throw new Error("unsupported CBOR value");
  }
  const parts = [head(5, value.size)];
  for (const [key, entry] of value) parts.push(encodeCbor(key), encodeCbor(entry));
  return join(parts);
}
