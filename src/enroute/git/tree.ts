import type { EnrouteClient } from "../api/client";
import { EnrouteError } from "../grpc/status";

/**
 * Git tree entries carry the file mode; `DiffCommit` and `ListTree` do not.
 *
 * A squash merge has to preserve executable bits and symlinks, so it reads the
 * raw tree object and parses Git's tree entry format: `<mode> <name>\0<oid>`.
 * That is object-format parsing, not the Git wire protocol — Korrekt never
 * negotiates a pack.
 */

export type GitFileMode = "regular" | "executable" | "symlink";

const TREE_MODE = "40000";
const MAX_DEPTH = 64;

function oidLength(repository: { objectFormat: string }): number {
  return repository.objectFormat === "sha256" ? 32 : 20;
}

function modeFrom(octal: string): GitFileMode | "tree" {
  if (octal === TREE_MODE || octal === "040000") return "tree";
  if (octal === "100755") return "executable";
  if (octal === "120000") return "symlink";
  return "regular";
}

function hex(bytes: Uint8Array): string {
  let out = "";
  for (const byte of bytes) out += byte.toString(16).padStart(2, "0");
  return out;
}

function parseTree(
  data: Uint8Array,
  oidBytes: number,
): Array<{ name: string; mode: string; objectId: string }> {
  const entries: Array<{ name: string; mode: string; objectId: string }> = [];
  let offset = 0;

  while (offset < data.length) {
    const space = data.indexOf(0x20, offset);
    if (space === -1) throw new Error("tree entry has no mode separator");
    const mode = new TextDecoder().decode(data.subarray(offset, space));

    const nul = data.indexOf(0x00, space + 1);
    if (nul === -1) throw new Error("tree entry has no name terminator");
    const name = new TextDecoder().decode(data.subarray(space + 1, nul));

    const oidStart = nul + 1;
    const oidEnd = oidStart + oidBytes;
    if (oidEnd > data.length) throw new Error("tree entry has a truncated object id");

    entries.push({ name, mode, objectId: hex(data.subarray(oidStart, oidEnd)) });
    offset = oidEnd;
  }

  return entries;
}

export async function readTreeModes(
  client: EnrouteClient,
  key: string,
  commitId: string,
  options: { maxEntries?: number } = {},
): Promise<Map<string, GitFileMode>> {
  const maxEntries = options.maxEntries ?? 50_000;
  const repository = await client.getRepository(key);
  const oidBytes = oidLength(repository);

  const history = await client.listCommits(key, commitId, { limit: 1 });
  const commit = history.commits[0];
  if (!commit) throw new EnrouteError(5, `no commit ${commitId}`);

  const modes = new Map<string, GitFileMode>();
  let seen = 0;

  async function walk(treeId: string, prefix: string, depth: number): Promise<void> {
    if (depth > MAX_DEPTH) throw new Error("tree is too deep");

    const object = await client.getObject(key, treeId, { maxBytes: 64 * 1024 * 1024 });
    if (object.header.kind !== "tree") {
      throw new Error(`${treeId} is not a tree`);
    }

    for (const entry of parseTree(object.data, oidBytes)) {
      if (++seen > maxEntries) throw new Error("tree has too many entries");
      const path = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
      const mode = modeFrom(entry.mode);

      if (mode === "tree") {
        await walk(entry.objectId, path, depth + 1);
      } else {
        modes.set(path, mode);
      }
    }
  }

  await walk(commit.treeId, "", 0);
  return modes;
}

/**
 * Every blob in one tree, path to object id, or `undefined` when the answer is a prefix.
 *
 * This is `ListTree`, not the parser above: the caller wants paths, the server walks the
 * directories, and a commit id is accepted directly, so a branch tip needs no extra hop.
 *
 * The walk is bounded: the client follows Enroute's pages up to its own ceiling, and
 * `maxEntries` caps what one `gh repo view` may hold, because language and licence
 * detection run on a field gh asks for eagerly. A prefix is not a tree: a percentage list
 * computed from part of a repository is a guess, so a truncated or oversized listing
 * answers `undefined` and the caller reports nothing rather than something wrong.
 */
export async function listTreeBlobs(
  client: EnrouteClient,
  key: string,
  commitId: string,
  options: { maxEntries?: number } = {},
): Promise<Map<string, string> | undefined> {
  const maxEntries = options.maxEntries ?? 20_000;

  const listing = await client.listTree(key, commitId, { maxEntries });
  if (listing.truncated) return undefined;

  const blobs = new Map<string, string>();
  for (const entry of listing.entries) {
    if (entry.kind !== "blob") continue;
    if (blobs.size >= maxEntries) return undefined;
    blobs.set(entry.path, entry.objectId);
  }

  return blobs;
}
