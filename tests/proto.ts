/**
 * A minimal proto3 writer, for tests only.
 *
 * Building the wire format by hand is the point: it checks the decoder against
 * the encoding itself rather than against a library's idea of it, so a shared
 * mistake cannot cancel out.
 */

export function varint(value: number): number[] {
  const out: number[] = [];
  let remaining = value;

  while (remaining > 0x7f) {
    out.push((remaining & 0x7f) | 0x80);
    remaining = Math.floor(remaining / 128);
  }

  out.push(remaining);
  return out;
}

export const tag = (field: number, wire: number): number[] =>
  varint((field << 3) | wire);

export const varintField = (field: number, value: number): number[] => [
  ...tag(field, 0),
  ...varint(value),
];

export const lengthDelimited = (
  field: number,
  payload: number[] | Uint8Array,
): number[] => [...tag(field, 2), ...varint(payload.length), ...payload];

export const text = (field: number, value: string): number[] =>
  lengthDelimited(field, new TextEncoder().encode(value));

export const concat = (...parts: number[][]): Uint8Array =>
  Uint8Array.from(parts.flat());

/**
 * `ObjectId` is a message whose `hex` is field 1 — not a bare string.
 * Encoding it as a string produces bytes that decode to nonsense.
 */
export const objectId = (field: number, hex: string): number[] =>
  lengthDelimited(field, text(1, hex));
