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

  /**
   * A 64-bit varint, for the fields that are genuinely 64-bit: object sizes and
   * timestamps. Negative int32 values arrive as ten-byte two's-complement
   * varints, which `varint()` refuses; this reads them without losing the low
   * bits.
   */
  #varint64(): bigint {
    let result = 0n;
    let shift = 0n;

    for (;;) {
      const byte = this.#buf[this.#pos++];
      if (byte === undefined) throw new Error("truncated varint");

      result |= BigInt(byte & 0x7f) << shift;
      if ((byte & 0x80) === 0) return result;

      shift += 7n;
      if (shift > 63n) throw new Error("varint exceeds 64 bits");
    }
  }

  /** The next field number and wire type. */
  tag(): { field: number; wire: number } {
    const value = this.#varint();
    // A field tag is at most 2^32 - 1: field numbers stop at 2^29 - 1 and three bits are
    // the wire type. `>>>` wraps anything larger to 32 bits, which would alias an invalid
    // tag onto a real field instead of refusing the message.
    if (value > 0xffffffff) throw new Error("field tag exceeds 32 bits");
    return { field: value >>> 3, wire: value & 0b111 };
  }

  varint(): number {
    return this.#varint();
  }

  /** A 64-bit unsigned value, as a JS number. Sizes in this contract fit. */
  uint64(): number {
    return Number(this.#varint64());
  }

  /** A signed int32, which protobuf encodes as a two's-complement varint. */
  int32(): number {
    return Number(BigInt.asIntN(32, this.#varint64()));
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
        this.#varint64();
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

/**
 * A minimal proto3 writer.
 *
 * proto3 omits fields at their default value, so `varint(field, 0)` and
 * `string(field, "")` emit nothing. That is correct for plain fields and wrong
 * for oneof members, where presence is the whole signal — so `message()` always
 * emits, even when the body is empty.
 */
export class Writer {
  #buf = new Uint8Array(64);
  #len = 0;

  get length(): number {
    return this.#len;
  }

  #ensure(extra: number): void {
    const needed = this.#len + extra;
    if (needed <= this.#buf.length) return;

    let size = this.#buf.length * 2;
    while (size < needed) size *= 2;

    const next = new Uint8Array(size);
    next.set(this.#buf.subarray(0, this.#len));
    this.#buf = next;
  }

  #byte(value: number): void {
    this.#ensure(1);
    this.#buf[this.#len++] = value;
  }

  #varintBig(value: bigint): void {
    let remaining = value;

    while (remaining > 0x7fn) {
      this.#byte(Number(remaining & 0x7fn) | 0x80);
      remaining >>= 7n;
    }

    this.#byte(Number(remaining));
  }

  #varint(value: number): void {
    this.#varintBig(BigInt(value));
  }

  tag(field: number, wire: number): this {
    this.#varintBig(BigInt((field << 3) | wire));
    return this;
  }

  /** An enum or integer field. Zero is omitted, per proto3. */
  varint(field: number, value: number): this {
    if (value === 0) return this;
    return (this.tag(field, 0), this.#varint(value), this);
  }

  /** A 64-bit unsigned field. Zero is omitted, per proto3. */
  uint64(field: number, value: number | bigint): this {
    const wide = BigInt(value);
    if (wide === 0n) return this;
    return (this.tag(field, 0), this.#varintBig(wide), this);
  }

  /**
   * A signed int32 field, encoded as protobuf does: ten bytes of
   * two's-complement varint for a negative value.
   */
  int32(field: number, value: number): this {
    if (value === 0) return this;
    return (this.tag(field, 0), this.#varintBig(BigInt.asUintN(64, BigInt(value))), this);
  }

  bool(field: number, value: boolean): this {
    return value ? this.varint(field, 1) : this;
  }

  bytes(field: number, value: Uint8Array): this {
    if (value.length === 0) return this;

    this.tag(field, 2);
    this.#varint(value.length);
    this.#ensure(value.length);
    this.#buf.set(value, this.#len);
    this.#len += value.length;
    return this;
  }

  string(field: number, value: string): this {
    if (value === "") return this;
    return this.bytes(field, new TextEncoder().encode(value));
  }

  /** Always emits the field, because a message field's presence carries meaning. */
  message(field: number, body: Writer): this {
    this.tag(field, 2);
    const bytes = body.finish();
    this.#varint(bytes.length);
    this.#ensure(bytes.length);
    this.#buf.set(bytes, this.#len);
    this.#len += bytes.length;
    return this;
  }

  finish(): Uint8Array {
    return this.#buf.slice(0, this.#len);
  }
}
