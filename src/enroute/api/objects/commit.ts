import { expectWire, Reader, Writer } from "../../hooks/wire";
import {
  decodeIdentity,
  decodeObjectId,
  encodeObjectId,
  encodeRepoKey,
  type EnrouteIdentity,
} from "../common";

/** Commits and the diff one commit makes against its parent. */

export interface EnrouteCommit {
  id: string;
  parentIds: string[];
  treeId: string;
  author: EnrouteIdentity;
  committer: EnrouteIdentity;
  summary: string;
  body: string;
}

export function encodeListCommitsRequest(input: {
  key: string;
  commitId: string;
  limit?: number;
  pageToken?: string;
}): Uint8Array {
  return new Writer()
    .message(1, encodeRepoKey(input.key))
    .message(2, encodeObjectId(input.commitId))
    .varint(3, input.limit ?? 0)
    .string(4, input.pageToken ?? "")
    .finish();
}

export function decodeListCommitsResponse(bytes: Uint8Array): {
  commits: EnrouteCommit[];
  nextPageToken: string;
} {
  const reader = new Reader(bytes);
  const commits: EnrouteCommit[] = [];
  let nextPageToken = "";

  while (!reader.done) {
    const { field, wire } = reader.tag();

    if (field === 1) {
      expectWire(wire, 2, "ListCommitsResponse.commits");
      commits.push(decodeCommit(reader.bytes()));
    } else if (field === 2) {
      expectWire(wire, 2, "ListCommitsResponse.next_page_token");
      nextPageToken = reader.string();
    } else {
      reader.skip(wire);
    }
  }

  return { commits, nextPageToken };
}

function decodeCommit(bytes: Uint8Array): EnrouteCommit {
  const reader = new Reader(bytes);
  const commit: EnrouteCommit = {
    id: "",
    parentIds: [],
    treeId: "",
    author: { name: "", email: "" },
    committer: { name: "", email: "" },
    summary: "",
    body: "",
  };

  while (!reader.done) {
    const { field, wire } = reader.tag();

    switch (field) {
      case 1:
        expectWire(wire, 2, "Commit.commit_id");
        commit.id = decodeObjectId(reader.bytes()) ?? "";
        break;
      case 2:
        expectWire(wire, 2, "Commit.parent_commit_ids");
        commit.parentIds.push(decodeObjectId(reader.bytes()) ?? "");
        break;
      case 3:
        expectWire(wire, 2, "Commit.tree_id");
        commit.treeId = decodeObjectId(reader.bytes()) ?? "";
        break;
      case 4:
        expectWire(wire, 2, "Commit.author");
        commit.author = decodeIdentity(reader.bytes());
        break;
      case 5:
        expectWire(wire, 2, "Commit.committer");
        commit.committer = decodeIdentity(reader.bytes());
        break;
      case 6:
        expectWire(wire, 2, "Commit.summary");
        commit.summary = reader.string();
        break;
      case 7:
        expectWire(wire, 2, "Commit.body");
        commit.body = reader.string();
        break;
      default:
        reader.skip(wire);
    }
  }

  return commit;
}

export interface FileChange {
  path: string;
  /** Unset means the path was added. */
  oldObjectId?: string;
  /** Unset means the path was deleted. */
  newObjectId?: string;
}

export function encodeDiffCommitRequest(input: {
  key: string;
  commitId: string;
  baseCommitId?: string;
}): Uint8Array {
  const writer = new Writer()
    .message(1, encodeRepoKey(input.key))
    .message(2, encodeObjectId(input.commitId));

  if (input.baseCommitId !== undefined) {
    writer.message(3, encodeObjectId(input.baseCommitId));
  }

  return writer.finish();
}

export function decodeDiffCommitResponse(bytes: Uint8Array): {
  changes: FileChange[];
  truncated: boolean;
} {
  const reader = new Reader(bytes);
  const changes: FileChange[] = [];
  let truncated = false;

  while (!reader.done) {
    const { field, wire } = reader.tag();

    if (field === 1) {
      expectWire(wire, 2, "DiffCommitResponse.changes");
      changes.push(decodeFileChange(reader.bytes()));
    } else if (field === 2) {
      expectWire(wire, 0, "DiffCommitResponse.truncated");
      truncated = reader.bool();
    } else {
      reader.skip(wire);
    }
  }

  return { changes, truncated };
}

function decodeFileChange(bytes: Uint8Array): FileChange {
  const reader = new Reader(bytes);
  const change: FileChange = { path: "" };

  while (!reader.done) {
    const { field, wire } = reader.tag();

    if (field === 1) {
      expectWire(wire, 2, "FileChange.path");
      change.path = reader.string();
    } else if (field === 2) {
      expectWire(wire, 2, "FileChange.old_object_id");
      const old = decodeObjectId(reader.bytes());
      if (old !== undefined) change.oldObjectId = old;
    } else if (field === 3) {
      expectWire(wire, 2, "FileChange.new_object_id");
      const next = decodeObjectId(reader.bytes());
      if (next !== undefined) change.newObjectId = next;
    } else {
      reader.skip(wire);
    }
  }

  return change;
}
