import { expectWire, Reader, Writer } from "../hooks/wire";
import {
  decodeObjectId,
  encodeIdentity,
  encodeObjectId,
  encodeRepoKey,
  type EnrouteIdentity,
} from "./common";

export type FileMode = "regular" | "executable" | "symlink";

const FILE_MODE_CODES: Record<FileMode, number> = {
  regular: 1,
  executable: 2,
  symlink: 3,
};

export type PathChange =
  | { path: string; put: { content: Uint8Array; mode?: FileMode } }
  | { path: string; delete: true };

export interface ExpectedOldCommit {
  /** The branch must hold this commit, which becomes the parent. */
  commitId?: string;
  /** The branch must not exist; the commit starts it. */
  absent?: boolean;
}

export interface CreateCommitInput {
  key: string;
  /** Fully qualified, e.g. `refs/heads/main`. */
  branch: string;
  /** Unset waives the compare-and-swap entirely. */
  expectedOldCommit?: ExpectedOldCommit;
  message: string;
  author: EnrouteIdentity;
  committer?: EnrouteIdentity;
  changes: PathChange[];
}

export interface CreateCommitResult {
  commitId: string;
  treeId: string;
  parentCommitId?: string;
}

export function encodeCreateCommitRequest(input: CreateCommitInput): Uint8Array {
  const writer = new Writer()
    .message(1, encodeRepoKey(input.key))
    .string(2, input.branch);

  if (input.expectedOldCommit) {
    const expected = new Writer();
    if (input.expectedOldCommit.commitId !== undefined) {
      expected.message(1, encodeObjectId(input.expectedOldCommit.commitId));
    } else if (input.expectedOldCommit.absent) {
      expected.message(2, new Writer());
    }
    writer.message(3, expected);
  }

  writer.string(4, input.message);
  writer.message(5, encodeIdentity(input.author));
  if (input.committer) writer.message(6, encodeIdentity(input.committer));

  for (const change of input.changes) {
    const body = new Writer().string(1, change.path);

    if ("put" in change) {
      const put = new Writer().bytes(1, change.put.content);
      if (change.put.mode) put.varint(2, FILE_MODE_CODES[change.put.mode]);
      body.message(2, put);
    } else {
      body.message(3, new Writer());
    }

    writer.message(7, body);
  }

  return writer.finish();
}

export function decodeCreateCommitResponse(bytes: Uint8Array): CreateCommitResult {
  const reader = new Reader(bytes);
  const result: CreateCommitResult = { commitId: "", treeId: "" };

  while (!reader.done) {
    const { field, wire } = reader.tag();

    if (field === 1) {
      expectWire(wire, 2, "CreateCommitResponse.commit_id");
      result.commitId = decodeObjectId(reader.bytes()) ?? "";
    } else if (field === 2) {
      expectWire(wire, 2, "CreateCommitResponse.tree_id");
      result.treeId = decodeObjectId(reader.bytes()) ?? "";
    } else if (field === 3) {
      expectWire(wire, 2, "CreateCommitResponse.parent_commit_id");
      result.parentCommitId = decodeObjectId(reader.bytes());
    } else {
      reader.skip(wire);
    }
  }

  return result;
}
