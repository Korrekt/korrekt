import type { EnrouteClient } from "../../src/enroute/api/client";
import { EnrouteError } from "../../src/enroute/grpc/status";
import type { EnrouteRepository } from "../../src/enroute/api/repository";

/** The substrate a route test talks to without a container: one repository, one commit. */
export const NOW = 1_700_000_000;
export const README = "c".repeat(40);
export const TREE = "b".repeat(40);
export const COMMIT = "a".repeat(40);
export const SUBTREE = "d".repeat(40);
export const INDEX = "e".repeat(40);
/** A head branch ahead of `main`, for the pull-request create route. */
export const FEATURE = "f".repeat(40);

export async function json<T = any>(response: Response): Promise<T> {
  return (await response.json()) as T;
}

export function fakeEnroute(
  options: {
    truncatedTree?: boolean;
    calls?: { diffCommit: number };
    /** Head-first history, when a test needs a branch ahead of the fake's only commit. */
    headCommits?: Array<{ id: string; summary: string; body: string }>;
    /** Extra branches, so a test can open a pull request through the REST create route. */
    refs?: Record<string, string>;
    /** Raw commit objects by id (0086): what a signature verification reads. */
    commitObjects?: Record<string, string>;
    /**
     * Text files per commit id, for a test that reads a file at a head (0103). Absent, the
     * fake serves the one README tree it always has.
     */
    files?: Record<string, Record<string, string>>;
    /**
     * Make `CreateCommit` do what it says: apply the changes, move the branch and keep the
     * tree, so a test can read back what a write wrote. Off by default — most tests only
     * need the commit id.
     */
    writable?: boolean;
    /** Filled by a writable fake with every commit written, for a test that reads it. */
    writes?: Array<{ branch: string; message: string; commitId: string }>;
  } = {},
): EnrouteClient {
  const repositories = new Map<string, EnrouteRepository>();
  repositories.set("acme/widgets", {
    key: "acme/widgets",
    defaultBranch: "refs/heads/main",
    lastPush: NOW,
    objectFormat: "sha1",
  });

  const blobs = new Map<string, Uint8Array>([
    [README, new TextEncoder().encode("# widgets\n")],
    [INDEX, new TextEncoder().encode("export {};\n")],
  ]);

  const refs = new Map<string, string>([
    ["refs/heads/main", COMMIT],
    ...Object.entries(options.refs ?? {}),
  ]);

  /** A blob id from its text, so a file's content is addressable the way Git's is. */
  const blobId = (text: string) => new Bun.CryptoHasher("sha1").update(text).digest("hex");
  /** Path to blob per commit, for the tests that read a file at a head. */
  const trees = new Map<string, Record<string, string>>();
  for (const [commitId, paths] of Object.entries(options.files ?? {})) {
    const entries: Record<string, string> = {};
    for (const [path, text] of Object.entries(paths)) {
      const id = blobId(text);
      blobs.set(id, new TextEncoder().encode(text));
      entries[path] = id;
    }
    trees.set(commitId, entries);
  }

  const commit = {
    id: COMMIT,
    parentIds: [] as string[],
    treeId: TREE,
    author: { name: "Octo Cat", email: "octocat@example.com", timestamp: NOW },
    committer: { name: "Octo Cat", email: "octocat@example.com", timestamp: NOW },
    summary: "Initial commit",
    body: "",
  };

  return {
    async createRepository(input) {
      const repo = {
        key: input.key,
        defaultBranch: input.defaultBranch ?? "refs/heads/main",
        lastPush: NOW,
        objectFormat: "sha1" as const,
      };
      repositories.set(input.key, repo);
      return repo;
    },
    async getRepository(key) {
      const repo = repositories.get(key);
      if (!repo) throw new EnrouteError(5, "no such repository");
      return repo;
    },
    async listRepositories() {
      return { repositories: [...repositories.values()], nextPageToken: "" };
    },
    async listAllRepositories() {
      return [...repositories.values()];
    },
    async deleteRepository(key) {
      repositories.delete(key);
    },
    async listRefs() {
      return {
        refs: [...refs.entries()].map(([name, objectId]) => ({ name, objectId })),
        defaultBranch: "refs/heads/main",
      };
    },
    async updateRefs(_key, updates) {
      // A created branch is a branch the next call can read: this is what makes a
      // proposal (branch, then commit on it) work against the fake.
      for (const update of updates) {
        if (update.newObjectId) refs.set(update.refname, update.newObjectId);
        else if (update.oldObjectId) refs.delete(update.refname);
      }
      return updates.map((update) => ({ refname: update.refname }));
    },
    async isAncestor(_key, ancestor, descendant) {
      return ancestor === descendant;
    },
    async getObject(_key, objectId) {
      const object = options.commitObjects?.[objectId];
      if (object) {
        const data = new TextEncoder().encode(object);
        return { header: { kind: "commit" as const, size: data.length }, data };
      }
      const data = blobs.get(objectId);
      if (!data) throw new EnrouteError(5, "no such object");
      return { header: { kind: "blob" as const, size: data.length }, data };
    },
    // `ListTree` walks the whole tree breadth-first and answers paths from the root of the
    // tree it was given, so a commit names everything and a subtree names only what is
    // under it. The console reads one level per directory; `?recursive=1` takes it whole.
    async listTree(_key: string, sha: string) {
      const files = trees.get(sha);
      if (files) {
        return {
          entries: Object.entries(files).map(([path, objectId]) => ({
            path,
            kind: "blob" as const,
            objectId,
          })),
          truncated: false,
        };
      }
      if (sha === SUBTREE) {
        return {
          entries: [{ path: "index.ts", kind: "blob" as const, objectId: INDEX }],
          truncated: false,
        };
      }
      return {
        entries: [
          { path: "README.md", kind: "blob" as const, objectId: README },
          { path: "src", kind: "tree" as const, objectId: SUBTREE },
          { path: "src/index.ts", kind: "blob" as const, objectId: INDEX },
        ],
        truncated: options.truncatedTree === true,
      };
    },
    async listCommits(_key, commitId) {
      // A walk from the base itself is one commit. From a branch it is that branch's
      // commits, head first, and then the base — the shape a count must stop at.
      if (commitId === COMMIT) return { commits: [commit], nextPageToken: "" };
      // A signed commit is its own history for the test that reads one object.
      if (options.commitObjects?.[commitId]) {
        return { commits: [{ ...commit, id: commitId }], nextPageToken: "" };
      }
      const ahead = (options.headCommits ?? []).map((ahead) => ({ ...commit, ...ahead }));
      if (ahead.length === 0) {
        ahead.push({
          ...commit,
          id: commitId,
          parentIds: [COMMIT],
          summary: `commit ${commitId.slice(0, 7)}`,
        });
      }
      return { commits: [...ahead, commit], nextPageToken: "" };
    },
    async diffCommit() {
      if (options.calls) options.calls.diffCommit++;
      return {
        changes: [{ path: "README.md", newObjectId: README }],
        truncated: false,
      };
    },
    async findMergeBases() {
      return { baseCommitIds: [COMMIT], exhausted: false };
    },
    async createCommit(input) {
      if (!options.writable) return { commitId: COMMIT, treeId: TREE };
      const branch = refs.get(input.branch);
      const expected = input.expectedOldCommit?.commitId;
      // The compare-and-set the write path relies on: a branch that moved under a write
      // refuses it, the way Enroute does.
      if (expected !== undefined && branch !== expected) {
        throw new EnrouteError(9, "the branch is not at the expected commit");
      }
      const files = { ...(trees.get(branch ?? COMMIT) ?? {}) };
      for (const change of input.changes) {
        if ("put" in change) {
          const id = blobId(change.put.content.toBase64());
          blobs.set(id, change.put.content);
          files[change.path] = id;
        } else {
          delete files[change.path];
        }
      }
      const commitId = blobId(`${input.message}\n${JSON.stringify(files)}\n${branch ?? ""}`);
      trees.set(commitId, files);
      refs.set(input.branch, commitId);
      options.writes?.push({ branch: input.branch, message: input.message, commitId });
      return { commitId, treeId: blobId(JSON.stringify(files)) };
    },
    close() {},
  };
}
