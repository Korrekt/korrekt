/**
 * A minimal proto3 wire-format reader.
 *
 * Bun has no protobuf API, so the choice was a dependency (`protobufjs`, ~1 MB
 * with its transitive packages) or this. The contract we consume is six small
 * messages with no maps, no 64-bit fields and no packed repeated values, so a
 * reader is a bounded problem — and everything it must handle is in the proto3
 * encoding spec rather than in someone else's implementation details.
 *
 * It reads only. Writing answers is added when the first answer exists.
 *
 * Unknown fields are skipped rather than treated as errors, because that is the
 * documented behaviour of protobuf and what lets Enroute add a field without
 * breaking every application at once.
 */

const WIRE_VARINT = 0;
const WIRE_I64 = 1;
const WIRE_LEN = 2;
const WIRE_I32 = 5;

export class Reader {
  readonly #buf: Uint8Array;
  #pos = 0;

  constructor(buf: Uint8Array) {
    this.#buf = buf;
  }

  get done(): boolean {
    return this.#pos >= this.#buf.length;
  }

  #varint(): number {
    let result = 0;
    let shift = 0;

    for (;;) {
      const byte = this.#buf[this.#pos++];
      if (byte === undefined) throw new Error("truncated varint");

      result += (byte & 0x7f) * 2 ** shift;
      if ((byte & 0x80) === 0) return result;

      shift += 7;
      // Stop before precision is lost. Nothing in this contract needs more.
      if (shift > 49) throw new Error("varint exceeds 2^53");
    }
  }

  /** The next field number and wire type. */
  tag(): { field: number; wire: number } {
    const value = this.#varint();
    return { field: value >>> 3, wire: value & 0b111 };
  }

  varint(): number {
    return this.#varint();
  }

  /** A length-delimited payload, as a view into the original buffer. */
  bytes(): Uint8Array {
    const length = this.#varint();
    const end = this.#pos + length;
    if (end > this.#buf.length) throw new Error("truncated length-delimited field");

    const slice = this.#buf.subarray(this.#pos, end);
    this.#pos = end;
    return slice;
  }

  string(): string {
    return new TextDecoder().decode(this.bytes());
  }

  bool(): boolean {
    return this.#varint() !== 0;
  }

  /** Advance past a field of a type this reader does not know. */
  skip(wire: number): void {
    switch (wire) {
      case WIRE_VARINT:
        this.#varint();
        return;
      case WIRE_I64:
        this.#pos += 8;
        break;
      case WIRE_LEN: {
        // Read the length first, then advance. Writing
        // `this.#pos += this.#varint()` reads the stale position before the
        // varint moves it, and lands the skip short by the varint's own width.
        const length = this.#varint();
        this.#pos += length;
        break;
      }
      case WIRE_I32:
        this.#pos += 4;
        break;
      default:
        throw new Error(`unsupported wire type ${wire}`);
    }

    if (this.#pos > this.#buf.length) throw new Error("truncated field");
  }
}

/** Assert a field's wire type before reading it as a particular shape. */
export function expectWire(wire: number, expected: number, field: string): void {
  if (wire !== expected) {
    // A mismatch means the schema and the peer disagree, which is worth an
    // error rather than a silently empty field.
    throw new Error(`field ${field}: expected wire type ${expected}, got ${wire}`);
  }
}
