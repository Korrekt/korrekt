import { expectWire, Reader, Writer } from "../../hooks/wire";
import { decodeObjectId, encodeObjectId, encodeRepoKey } from "../common";

/** `GetObject` and the header that announces what the stream is about to carry. */

export type ObjectKind = "commit" | "tree" | "blob" | "tag" | "unspecified";
const OBJECT_KINDS: Record<number, ObjectKind> = {
  1: "commit",
  2: "tree",
  3: "blob",
  4: "tag",
};

export interface ObjectHeader {
  kind: ObjectKind;
  size: number;
}

export function encodeGetObjectRequest(key: string, objectId: string): Uint8Array {
  return new Writer().message(1, encodeRepoKey(key)).message(2, encodeObjectId(objectId)).finish();
}

/** `GetObjectResponse` is a header, then data chunks. */
export function decodeGetObjectResponse(bytes: Uint8Array): {
  header?: ObjectHeader;
  data?: Uint8Array;
} {
  const reader = new Reader(bytes);

  while (!reader.done) {
    const { field, wire } = reader.tag();

    if (field === 1) {
      expectWire(wire, 2, "GetObjectResponse.header");
      return { header: decodeObjectHeader(reader.bytes()) };
    }
    if (field === 2) {
      expectWire(wire, 2, "GetObjectResponse.data");
      return { data: reader.bytes() };
    }
    reader.skip(wire);
  }

  return {};
}

function decodeObjectHeader(bytes: Uint8Array): ObjectHeader {
  const reader = new Reader(bytes);
  let kind: ObjectKind = "unspecified";
  let size = 0;

  while (!reader.done) {
    const { field, wire } = reader.tag();
    if (field === 1) {
      expectWire(wire, 0, "ObjectHeader.kind");
      kind = OBJECT_KINDS[reader.varint()] ?? "unspecified";
    } else if (field === 2) {
      expectWire(wire, 0, "ObjectHeader.size");
      size = reader.uint64();
    } else {
      reader.skip(wire);
    }
  }

  return { kind, size };
}
