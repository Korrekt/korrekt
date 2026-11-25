import { expectWire, Reader, Writer } from "../../hooks/wire";
import { decodeObjectId, encodeObjectId, encodeRepoKey } from "../common";

/** `FindMergeBases`: what a merge would have to reconcile. */

export function encodeFindMergeBasesRequest(input: {
  key: string;
  commitA: string;
  commitB: string;
}): Uint8Array {
  return new Writer()
    .message(1, encodeRepoKey(input.key))
    .message(2, encodeObjectId(input.commitA))
    .message(3, encodeObjectId(input.commitB))
    .finish();
}

export function decodeFindMergeBasesResponse(bytes: Uint8Array): {
  baseCommitIds: string[];
  exhausted: boolean;
} {
  const reader = new Reader(bytes);
  const baseCommitIds: string[] = [];
  let exhausted = false;

  while (!reader.done) {
    const { field, wire } = reader.tag();

    if (field === 1) {
      expectWire(wire, 2, "FindMergeBasesResponse.base_commit_ids");
      const id = decodeObjectId(reader.bytes());
      if (id !== undefined) baseCommitIds.push(id);
    } else if (field === 2) {
      expectWire(wire, 0, "FindMergeBasesResponse.exhausted");
      exhausted = reader.bool();
    } else {
      reader.skip(wire);
    }
  }

  return { baseCommitIds, exhausted };
}
