import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { ApiDeps } from "../src/api/v3/helpers";
import type { EnrouteClient } from "../src/enroute/api/client";
import { createMergeQueue } from "../src/policy/merge-queue";
import { createJsonlStore } from "../src/store/store";
import type { PullRecord } from "../src/store/types";

const NOW = 1_700_000_000;
const BASE = "1".repeat(40);
const HEAD = "2".repeat(40);
const MERGED = "3".repeat(40);
const TREE = "4".repeat(40);
const BLOB = "ab".repeat(20);
const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function rawTree(): Uint8Array {
  const head = new TextEncoder().encode("100644 a.ts\0");
  const oid = new Uint8Array(20);
  for (let index = 0; index < 20; index++) oid[index] = 0xab;
  const out = new Uint8Array(head.length + oid.length);
  out.set(head, 0);
  out.set(oid, head.length);
  return out;
}

async function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "korrekt-queue-"));
  dirs.push(dir);
  const store = createJsonlStore({ dataDir: dir, lock: false });
  await store.repositories.put(
    {
      id: "acme/widgets",
      key: "acme/widgets",
      description: "",
      private: true,
      archived: false,
      defaultBranch: "main",
      createdAt: NOW,
      updatedAt: NOW,
      createdBy: { sub: "user-1", login: "octocat" },
      version: 1,
    },
    0,
  );

  let createCalls = 0;
  const enroute = {
    async getRepository(key: string) {
      return {
        key,
        defaultBranch: "refs/heads/main",
        lastPush: NOW,
        objectFormat: "sha1" as const,
      };
    },
    async listRefs() {
      return {
        refs: [
          { name: "refs/heads/main", objectId: BASE },
          { name: "refs/heads/feature", objectId: HEAD },
        ],
        defaultBranch: "refs/heads/main",
      };
    },
    async isAncestor(_key: string, ancestor: string, descendant: string) {
      return ancestor === BASE && (descendant === HEAD || descendant === BASE);
    },
    async listCommits() {
      return {
        commits: [
          {
            id: HEAD,
            parentIds: [BASE],
            treeId: TREE,
            author: { name: "Octo Cat", email: "octo@example.com", timestamp: NOW },
            committer: { name: "Octo Cat", email: "octo@example.com", timestamp: NOW },
            summary: "Change",
            body: "",
          },
        ],
        nextPageToken: "",
      };
    },
    async getObject(_key: string, objectId: string) {
      if (objectId === TREE) {
        return {
          header: { kind: "tree" as const, size: 0 },
          data: rawTree(),
        };
      }
      return {
        header: { kind: "blob" as const, size: 4 },
        data: new TextEncoder().encode("new\n"),
      };
    },
    async diffCommit() {
      return { changes: [{ path: "a.ts", newObjectId: BLOB }], truncated: false };
    },
    async createCommit() {
      createCalls++;
      return { commitId: MERGED, treeId: TREE };
    },
    async updateRefs(_key: string, updates: Array<{ refname: string }>) {
      return updates.map((update) => ({ refname: update.refname }));
    },
  } as unknown as EnrouteClient;

  const deps: ApiDeps = {
    enroute,
    store,
    registry: {} as never,
    publicUrl: "http://github.localhost",
    apiBaseUrl: "http://github.localhost/api/v3",
    ghesVersion: "3.13.0",
    tokenSecret: "secret",
    now: () => NOW,
  };

  const pull: PullRecord = {
    id: "7",
    version: 1,
    number: 7,
    title: "Change a file",
    body: "Body",
    state: "open",
    draft: false,
    author: { sub: "user-2", login: "hubot" },
    headRef: "feature",
    headSha: HEAD,
    baseRef: "main",
    baseSha: BASE,
    createdAt: NOW,
    updatedAt: NOW,
  };
  await store.repo("acme/widgets").pulls.put(pull, 0);
  return { deps, store, pull, calls: () => createCalls };
}

describe("merge queue", () => {
  test("merges a queued pull request once", async () => {
    const { deps, store, pull, calls } = await fixture();
    const queue = createMergeQueue({ deps });
    deps.mergeQueue = queue;

    const entry = await queue.enqueue("acme/widgets", pull, {
      sub: "user-1",
      login: "octocat",
    });
    expect(entry.state).toBe("queued");

    for (let attempt = 0; attempt < 50; attempt++) {
      await Bun.sleep(5);
      if ((await queue.list("acme/widgets"))[0]?.state === "merged") break;
    }

    const done = (await queue.list("acme/widgets"))[0];
    expect(done?.state).toBe("merged");
    expect(done?.mergeCommit).toBe(MERGED);
    expect((await store.repo("acme/widgets").pulls.get("7"))?.state).toBe("merged");
    expect(calls()).toBe(1);
    queue.stop();
  });

  test("fails instead of merging a head that changed while queued", async () => {
    const { deps, store, pull, calls } = await fixture();
    const queue = createMergeQueue({ deps });
    deps.mergeQueue = queue;

    await queue.enqueue("acme/widgets", pull, { sub: "user-1", login: "octocat" });
    const current = await store.repo("acme/widgets").pulls.get("7");
    if (current) {
      await store
        .repo("acme/widgets")
        .pulls.put(
          { ...current, headSha: "9".repeat(40), version: current.version + 1 },
          current.version,
        );
    }

    for (let attempt = 0; attempt < 50; attempt++) {
      await Bun.sleep(5);
      if ((await queue.list("acme/widgets"))[0]?.state === "failed") break;
    }

    const done = (await queue.list("acme/widgets"))[0];
    expect(done?.state).toBe("failed");
    expect(done?.error).toContain("head branch changed");
    expect((await store.repo("acme/widgets").pulls.get("7"))?.state).toBe("open");
    expect(calls()).toBe(0);
    queue.stop();
  });

  test("removes an entry before the worker starts", async () => {
    const { deps, store, pull, calls } = await fixture();
    const queue = createMergeQueue({ deps });
    await queue.enqueue("acme/widgets", pull, { sub: "user-1", login: "octocat" });
    await queue.remove("acme/widgets", 7);
    expect(await queue.list("acme/widgets")).toEqual([]);
    expect((await store.repo("acme/widgets").pulls.get("7"))?.state).toBe("open");
    expect(calls()).toBe(0);
    queue.stop();
  });
});
