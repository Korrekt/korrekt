import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { ApiDeps } from "../src/api/v3/helpers";
import type { EnrouteClient } from "../src/enroute/api/client";
import { createApprovalRuleStore } from "../src/policy/approval-rules";
import { MERGE_LEASE_KIND, acquireMergeLease, createMergeQueue } from "../src/policy/merge-queue";
import { loadMigrations, migrate } from "../src/store/migrate";
import { EXPECTED_SCHEMA_VERSION } from "../src/store/schema";
import { sqliteDriver } from "../src/store/sql";
import { createSqlStore } from "../src/store/sql-store";
import { createJsonlStore } from "../src/store/store";
import type { PullRecord, Store } from "../src/store/types";

const NOW = 1_700_000_000;
const BASE = "1".repeat(40);
const HEAD = "2".repeat(40);
const MERGED = "3".repeat(40);
const TREE = "4".repeat(40);
const BLOB = "ab".repeat(20);
const dirs: string[] = [];
const closers: Array<() => void> = [];

afterEach(() => {
  for (const close of closers.splice(0)) close();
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
  return await withStore(createJsonlStore({ dataDir: dir, lock: false }));
}

/** A store with leases, so the queue takes its multi-replica path. */
async function sqlFixture() {
  const driver = sqliteDriver();
  await migrate({
    driver,
    owner: "test",
    now: NOW,
    expectedVersion: EXPECTED_SCHEMA_VERSION,
    migrations: loadMigrations(),
    waitMs: 100,
  });
  const store = await createSqlStore({
    driver,
    now: () => NOW,
    expectedVersion: EXPECTED_SCHEMA_VERSION,
  });
  closers.push(() => store.close());
  // A SQL store makes `approvalStoreFor` derive one from `config.storeUrl`, which is the
  // deployment's rqlite. An explicit store keeps the test on its own database.
  return await withStore(store, {
    approvalRules: createApprovalRuleStore({ driver, now: () => NOW }),
  });
}

async function withStore(store: Store, extra: Partial<ApiDeps> = {}) {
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
    ...extra,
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

describe("merge queue leases", () => {
  test("a merge lease is exclusive and reclaimable after it expires", async () => {
    const { store } = await sqlFixture();
    const leases = store.leases;
    if (!leases) throw new Error("the SQL store must expose leases");
    const input = { leases, key: "acme/widgets", pullNumber: 7 };
    const first = await acquireMergeLease({ ...input, owner: "replica-a", now: () => NOW });
    expect(first?.attempts).toBe(1);

    // Another replica sees the lease held and does not start a second merge.
    expect(
      await acquireMergeLease({ ...input, owner: "replica-b", now: () => NOW }),
    ).toBeUndefined();
    expect(await first?.renew()).toBe(true);

    // Past the TTL the holder is presumed dead: the next replica claims the same row.
    const later = () => NOW + 121;
    const second = await acquireMergeLease({ ...input, owner: "replica-b", now: later });
    expect(second?.id).toBe(first?.id);
    expect(second?.attempts).toBe(2);
    expect(await first?.renew()).toBe(false);
    expect(await second?.release("done")).toBe(true);
    expect((await leases.list({ kind: MERGE_LEASE_KIND })).length).toBe(1);
  });

  test("one lease row names the entry, so a second replica cannot merge it", async () => {
    const { deps, store, pull, calls } = await sqlFixture();
    const leases = store.leases;
    if (!leases) throw new Error("the SQL store must expose leases");
    const queue = createMergeQueue({ deps, sweepSeconds: 0 });
    deps.mergeQueue = queue;

    // Another replica is already merging this pull request.
    const busy = await acquireMergeLease({
      leases,
      key: "acme/widgets",
      pullNumber: pull.number,
      owner: "replica-b",
      now: () => NOW,
    });
    expect(busy).toBeDefined();

    await queue.enqueue("acme/widgets", pull, { sub: "user-1", login: "octocat" });
    await Bun.sleep(30);
    expect((await queue.list("acme/widgets"))[0]?.state).toBe("queued");
    expect(calls()).toBe(0);

    // When that replica lets go, this one takes the entry and merges it exactly once.
    await busy?.release("done");
    queue.kick("acme/widgets");
    for (let attempt = 0; attempt < 100; attempt++) {
      await Bun.sleep(10);
      if ((await queue.list("acme/widgets"))[0]?.state === "merged") break;
    }

    const done = (await queue.list("acme/widgets"))[0];
    expect(done?.state).toBe("merged");
    expect(calls()).toBe(1);
    const rows = await leases.list({ kind: MERGE_LEASE_KIND });
    expect(rows.length).toBe(1);
    expect(rows[0]?.state).toBe("done");
    expect(rows[0]?.attempts).toBe(2);
    queue.stop();
  });
});

describe("a replica that died mid-merge", () => {
  test("its entry is picked up once its lease expires, not left merging", async () => {
    const { deps, store, pull, calls } = await sqlFixture();
    const leases = store.leases;
    if (!leases) throw new Error("the SQL store must expose leases");

    // The dead replica claimed the lease and recorded "merging", then stopped.
    const dead = await acquireMergeLease({
      leases,
      key: "acme/widgets",
      pullNumber: pull.number,
      owner: "dead-replica",
      now: () => NOW,
      ttlSeconds: 30,
    });
    expect(dead).toBeDefined();
    await store.repo("acme/widgets").mergeQueue.put(
      {
        id: String(pull.number),
        version: 1,
        pullNumber: pull.number,
        headSha: HEAD,
        baseRef: "main",
        enqueuedBy: { sub: "user-1", login: "octocat" },
        enqueuedAt: NOW,
        state: "merging",
        updatedAt: NOW,
      },
      0,
    );

    // A replacement replica starts after the TTL; it must not wait for a restart of the
    // dead one, and it must not merge on top of a merge that already landed.
    const queue = createMergeQueue({ deps, now: () => NOW + 200, sweepSeconds: 0 });
    deps.mergeQueue = queue;
    await queue.start();

    for (let attempt = 0; attempt < 100; attempt++) {
      await Bun.sleep(10);
      if ((await queue.list("acme/widgets"))[0]?.state === "merged") break;
    }

    expect((await queue.list("acme/widgets"))[0]?.state).toBe("merged");
    expect(calls()).toBe(1);
    const rows = await leases.list({ kind: MERGE_LEASE_KIND });
    expect(rows[0]?.attempts).toBe(2);
    expect(rows[0]?.state).toBe("done");
    queue.stop();
  });
});
