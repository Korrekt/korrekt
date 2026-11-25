import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ApiDeps } from "../../src/api/v3/helpers";
import type { EnrouteClient } from "../../src/enroute/api/client";
import { createApprovalRuleStore } from "../../src/policy/approval-rules";
import {
  MERGE_LEASE_KIND,
  acquireMergeLease,
  createMergeQueue,
} from "../../src/policy/merge-queue";
import { loadMigrations, migrate } from "../../src/store/migrate";
import { EXPECTED_SCHEMA_VERSION } from "../../src/store/schema";
import { sqliteDriver } from "../../src/store/sql";
import { createSqlStore } from "../../src/store/sql-store";
import { createJsonlStore } from "../../src/store/store";
import type { PullRecord, Store } from "../../src/store/types";

export const NOW = 1_700_000_000;
export const BASE = "1".repeat(40);
export const HEAD = "2".repeat(40);
export const MERGED = "3".repeat(40);
export const TREE = "4".repeat(40);
export const BLOB = "ab".repeat(20);
export const dirs: string[] = [];
export const closers: Array<() => void> = [];

export function cleanup(): void {
  for (const close of closers.splice(0)) close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
}

export function rawTree(): Uint8Array {
  const head = new TextEncoder().encode("100644 a.ts\0");
  const oid = new Uint8Array(20);
  for (let index = 0; index < 20; index++) oid[index] = 0xab;
  const out = new Uint8Array(head.length + oid.length);
  out.set(head, 0);
  out.set(oid, head.length);
  return out;
}

export async function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "korrekt-queue-"));
  dirs.push(dir);
  return await withStore(createJsonlStore({ dataDir: dir, lock: false }));
}

/** A store with leases, so the queue takes its multi-replica path. */
export async function sqlFixture() {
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

export async function withStore(store: Store, extra: Partial<ApiDeps> = {}) {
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
