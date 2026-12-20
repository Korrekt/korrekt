import { expectWire, Reader, Writer } from "../../hooks/wire";
import { decodeObjectId, encodeObjectId, encodeRepoKey } from "../common";

/**
 * `ListTree`: one flattened directory listing, answered in pages since Enroute 0.4.2.
 *
 * A page says whether another follows with `next_page_token`, and the caller sends it back
 * in `page_token`; the token names the tree that was listed, so a listing cannot change
 * halfway through a walk when the branch moves.
 */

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

export function encodeListTreeRequest(key: string, objectId: string, pageToken = ""): Uint8Array {
  const writer = new Writer().message(1, encodeRepoKey(key)).message(2, encodeObjectId(objectId));
  // A token names the tree itself, so `object_id` is not read on a later page; sending it
  // keeps every page the same request with one field added.
  if (pageToken !== "") writer.string(7, pageToken);
  return writer.finish();
}

export interface ListTreePage {
  entries: TreeEntry[];
  nextPageToken: string;
}

export function decodeListTreeResponse(bytes: Uint8Array): ListTreePage {
  const reader = new Reader(bytes);
  const entries: TreeEntry[] = [];
  let nextPageToken = "";

  while (!reader.done) {
    const { field, wire } = reader.tag();

    if (field === 1) {
      expectWire(wire, 2, "ListTreeResponse.entries");
      entries.push(decodeTreeEntry(reader.bytes()));
    } else if (field === 3) {
      expectWire(wire, 2, "ListTreeResponse.next_page_token");
      nextPageToken = reader.string();
    } else {
      // `truncated` and `resolved` are the server's own account of this page; the walk is
      // complete when no token comes back, not when the flag is clear.
      reader.skip(wire);
    }
  }

  return { entries, nextPageToken };
}

/**
 * Walk the pages until the listing ends or `maxEntries` is passed.
 *
 * `truncated` is the caller's ceiling rather than the server's: stopping here means the
 * answer is a prefix, and a prefix is not a tree.
 */
export async function collectListTree(
  fetchPage: (pageToken: string) => Promise<ListTreePage>,
  maxEntries: number,
): Promise<ListTreeResult> {
  const entries: TreeEntry[] = [];
  const seen = new Set<string>();
  let pageToken = "";

  for (;;) {
    const page = await fetchPage(pageToken);
    entries.push(...page.entries);

    if (page.nextPageToken === "") return { entries, truncated: false };

    // A token already asked for is a server that will not finish the walk; the answer
    // stops there, and it is a prefix.
    if (seen.has(page.nextPageToken) || entries.length >= maxEntries) {
      return { entries, truncated: true };
    }

    seen.add(page.nextPageToken);
    pageToken = page.nextPageToken;
  }
}

/**
 * The same walk over Enroute's stream: `run` sends one request and feeds every message it
 * answers into `collect`, and the token on the last one asks for the page after it.
 */
export async function listTreePages(
  run: (pageToken: string, collect: (message: Uint8Array) => void) => Promise<void>,
  maxEntries: number,
): Promise<ListTreeResult> {
  return collectListTree(async (pageToken) => {
    const page: ListTreePage = { entries: [], nextPageToken: "" };
    await run(pageToken, (message) => {
      const decoded = decodeListTreeResponse(message);
      page.entries.push(...decoded.entries);
      page.nextPageToken = decoded.nextPageToken || page.nextPageToken;
    });
    return page;
  }, maxEntries);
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
