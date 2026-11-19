import { expectWire, Reader, Writer } from "../hooks/wire";

/**
 * The small shapes both directions of the Enroute API spell.
 *
 * Field numbers are from `proto/enroute/api/v1alpha1`; the protos stay the
 * reference, but nothing parses them at runtime (D14/D15).
 */

export interface EnrouteIdentity {
  name: string;
  email: string;
  /** Unix seconds. Unset means Enroute uses the arrival time. */
  timestamp?: number;
  /** Whole minutes east of UTC, as git records it. */
  utcOffsetSeconds?: number;
}

export const TIMESTAMP = { seconds: 1, nanos: 2 } as const;

export function encodeRepoKey(key: string): Writer {
  return new Writer().string(1, key);
}

export function decodeRepoKey(bytes: Uint8Array): string {
  const reader = new Reader(bytes);
  let key = "";

  while (!reader.done) {
    const { field, wire } = reader.tag();
    if (field === 1) {
      expectWire(wire, 2, "RepoKey.key");
      key = reader.string();
    } else {
      reader.skip(wire);
    }
  }

  return key;
}

export function encodeObjectId(hex: string): Writer {
  return new Writer().string(1, hex);
}

export function decodeObjectId(bytes: Uint8Array): string | undefined {
  const reader = new Reader(bytes);
  let hex: string | undefined;

  while (!reader.done) {
    const { field, wire } = reader.tag();
    if (field === 1) {
      expectWire(wire, 2, "ObjectId.hex");
      hex = reader.string();
    } else {
      reader.skip(wire);
    }
  }

  return hex === "" ? undefined : hex;
}

export function encodeTimestamp(seconds: number): Writer {
  const whole = Math.floor(seconds);
  const nanos = Math.round((seconds - whole) * 1e9);
  return new Writer().uint64(1, whole).varint(2, nanos);
}

export function decodeTimestamp(bytes: Uint8Array): number | undefined {
  const reader = new Reader(bytes);
  let seconds = 0;
  let nanos = 0;

  while (!reader.done) {
    const { field, wire } = reader.tag();
    if (field === 1) {
      expectWire(wire, 0, "Timestamp.seconds");
      seconds = reader.uint64();
    } else if (field === 2) {
      expectWire(wire, 0, "Timestamp.nanos");
      nanos = reader.varint();
    } else {
      reader.skip(wire);
    }
  }

  return seconds === 0 && nanos === 0 ? undefined : seconds + nanos / 1e9;
}

export function encodeIdentity(identity: EnrouteIdentity): Writer {
  const writer = new Writer()
    .string(1, identity.name)
    .string(2, identity.email);

  if (identity.timestamp !== undefined) {
    writer.message(3, encodeTimestamp(identity.timestamp));
  }
  if (identity.utcOffsetSeconds !== undefined) {
    writer.int32(4, identity.utcOffsetSeconds);
  }

  return writer;
}

export function decodeIdentity(bytes: Uint8Array): EnrouteIdentity {
  const reader = new Reader(bytes);
  const identity: EnrouteIdentity = { name: "", email: "" };

  while (!reader.done) {
    const { field, wire } = reader.tag();

    switch (field) {
      case 1:
        expectWire(wire, 2, "Identity.name");
        identity.name = reader.string();
        break;
      case 2:
        expectWire(wire, 2, "Identity.email");
        identity.email = reader.string();
        break;
      case 3: {
        expectWire(wire, 2, "Identity.timestamp");
        const timestamp = decodeTimestamp(reader.bytes());
        if (timestamp !== undefined) identity.timestamp = timestamp;
        break;
      }
      case 4:
        expectWire(wire, 0, "Identity.utc_offset_seconds");
        identity.utcOffsetSeconds = reader.int32();
        break;
      default:
        reader.skip(wire);
    }
  }

  return identity;
}

/** A one-of message member, which is present even when its body is empty. */
export function encodePresent(field: number, body?: Writer): Writer {
  const writer = new Writer();
  return writer.message(field, body ?? new Writer());
}
