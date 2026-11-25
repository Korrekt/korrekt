import type { EnrouteClient } from "../../src/enroute/api/client";
import { EnrouteError } from "../../src/enroute/grpc/status";
import type { RepositoryRegistry } from "../../src/enroute/api/registry";

import { NOW, SHA, TREE } from "./constants";

// ---------------------------------------------------------------------------
// A fake Enroute: repository existence, one branch and a bounded blob tree.

export function fakeEnroute(keys: string[]): EnrouteClient {
  const known = new Set(keys);
  const files = Array.from({ length: 200 }, (_, index) => {
    const text =
      index % 10 === 0
        ? `export const needle = ${index};\n`
        : `export const widget${index} = ${index};\n`;
    return {
      path: `src/module-${String(index).padStart(3, "0")}.ts`,
      objectId: `blob-${index}`,
      text,
    };
  });
  const blobs = new Map(files.map((file) => [file.objectId, new TextEncoder().encode(file.text)]));

  const commits = Array.from({ length: 100 }, (_, index) => ({
    id: `${String(index).padStart(40, "0")}`,
    parentIds: [] as string[],
    treeId: TREE,
    author: { name: "Octo Cat", email: "octocat@example.com", timestamp: NOW - index * 60 },
    committer: { name: "Octo Cat", email: "octocat@example.com", timestamp: NOW - index * 60 },
    summary:
      index % 20 === 0 ? `Fix needle handling in module ${index}` : `Refactor widget ${index}`,
    body: "The scheduler now drains in order.",
  }));

  return {
    async getRepository(key: string) {
      if (!known.has(key)) throw new EnrouteError(5, "no such repository");
      return {
        key,
        defaultBranch: "refs/heads/main",
        lastPush: NOW,
        objectFormat: "sha1" as const,
      };
    },
    async listAllRepositories() {
      return keys.map((key) => ({
        key,
        defaultBranch: "refs/heads/main",
        lastPush: NOW,
        objectFormat: "sha1" as const,
      }));
    },
    async listRefs() {
      return {
        refs: [{ name: "refs/heads/main", objectId: SHA }],
        defaultBranch: "refs/heads/main",
      };
    },
    async listCommits() {
      return { commits, nextPageToken: "" };
    },
    async listTree() {
      return {
        entries: files.map((file) => ({
          path: file.path,
          kind: "blob" as const,
          objectId: file.objectId,
        })),
        truncated: false,
      };
    },
    async getObject(_key: string, objectId: string) {
      const data = blobs.get(objectId);
      if (!data) throw new EnrouteError(5, "no such object");
      return { header: { kind: "blob" as const, size: data.length }, data };
    },
    async diffCommit() {
      return { changes: [], truncated: false };
    },
    async findMergeBases() {
      return { baseCommitIds: [SHA], exhausted: false };
    },
    async createCommit() {
      return { commitId: SHA, treeId: TREE };
    },
    async updateRefs() {
      return [];
    },
    async isAncestor() {
      return true;
    },
    async deleteRepository() {},
    async createRepository(input: { key: string }) {
      return {
        key: input.key,
        defaultBranch: "refs/heads/main",
        lastPush: NOW,
        objectFormat: "sha1" as const,
      };
    },
    close() {},
  } as unknown as EnrouteClient;
}

export function registryOf(keys: string[]): RepositoryRegistry {
  const set = new Set(keys);
  return {
    ready: () => true,
    has: (key) => set.has(key),
    keys: () => keys,
    refresh: async () => {},
    start: () => {},
    stop: () => {},
    noteCreated: (key) => {
      set.add(key);
      keys.push(key);
    },
    noteDeleted: (key) => {
      set.delete(key);
      const at = keys.indexOf(key);
      if (at !== -1) keys.splice(at, 1);
    },
    lastError: () => undefined,
  };
}
