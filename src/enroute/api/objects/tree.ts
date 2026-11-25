import { expectWire, Reader, Writer } from "../../hooks/wire";
import { decodeObjectId, encodeObjectId, encodeRepoKey } from "../common";

/** `ListTree`: one flattened directory listing, possibly truncated. */

export type TreeKind = "blob" | "tree";

const TREE_KINDS: Record<number, TreeKind> = {
  2: "tree",
  3: "blob",
};

export interface TreeEntry {
  path: string;
  kind: TreeKind;
  objectId: string;
}

export interface ListTreeResult {
  entries: TreeEntry[];
  truncated: boolean;
}

export function encodeListTreeRequest(key: string, objectId: string): Uint8Array {
  return new Writer().message(1, encodeRepoKey(key)).message(2, encodeObjectId(objectId)).finish();
}

export function decodeListTreeResponse(bytes: Uint8Array): {
  entries: TreeEntry[];
  truncated: boolean;
} {
  const reader = new Reader(bytes);
  const entries: TreeEntry[] = [];
  let truncated = false;

  while (!reader.done) {
    const { field, wire } = reader.tag();

    if (field === 1) {
      expectWire(wire, 2, "ListTreeResponse.entries");
      entries.push(decodeTreeEntry(reader.bytes()));
    } else if (field === 2) {
      expectWire(wire, 0, "ListTreeResponse.truncated");
      truncated = reader.bool();
    } else {
      reader.skip(wire);
    }
  }

  return { entries, truncated };
}

function decodeTreeEntry(bytes: Uint8Array): TreeEntry {
  const reader = new Reader(bytes);
  let path = "";
  let kind: TreeKind = "blob";
  let objectId = "";

  while (!reader.done) {
    const { field, wire } = reader.tag();

    if (field === 1) {
      expectWire(wire, 2, "TreeEntry.path");
      path = reader.string();
    } else if (field === 2) {
      expectWire(wire, 0, "TreeEntry.kind");
      kind = TREE_KINDS[reader.varint()] ?? "blob";
    } else if (field === 3) {
      expectWire(wire, 2, "TreeEntry.object_id");
      objectId = decodeObjectId(reader.bytes()) ?? "";
    } else {
      reader.skip(wire);
    }
  }

  return { path, kind, objectId };
}
