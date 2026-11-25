import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApiV3 } from "../../src/api/v3";
import type { ApiDeps } from "../../src/api/v3/helpers";
import { mergePullRequest } from "../../src/api/v3/pulls";
import type { EnrouteClient } from "../../src/enroute/api/client";
import { EnrouteError } from "../../src/enroute/grpc/status";
import { mintToken } from "../../src/enroute/hooks/token";
import { createJsonlStore } from "../../src/store/store";
import type { Actor, PullRecord } from "../../src/store/types";
import type { WebhookDispatcher, WebhookEventInput } from "../../src/webhooks/deliver";

export const NOW = 1_700_000_000;
export const TOKEN_SECRET = "commit-events-token-secret";
/** The base tip, which is what a merge is written on. */
export const OLD = "1".repeat(40);
/** The pull request's head. */
export const HEAD = "2".repeat(40);
/** The commit Korrekt makes. */
export const NEW = "3".repeat(40);
export const README = "4".repeat(40);
export const KORREKT_DIR = "5".repeat(40);
export const CI_BLOB = "6".repeat(40);
export const TREE = "7".repeat(40);
export const CHANGED = "8".repeat(40);

export const PIPELINE = [
  "jobs:",
  "  build:",
  "    image: alpine:3.20",
  "    steps:",
  "      - run: echo build",
].join("\n");

export const dirs: string[] = [];

export function cleanup(): void {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
}

export function blob(text: string) {
  const data = new TextEncoder().encode(text);
  return { header: { kind: "blob" as const, size: data.length }, data };
}

/** Git's tree object, for `readTreeModes` during a squash merge. */
export function rawTree(): Uint8Array {
  const head = new TextEncoder().encode("100644 a.ts\0");
  const oid = new Uint8Array(20).fill(0xab);
  const out = new Uint8Array(head.length + oid.length);
  out.set(head, 0);
  out.set(oid, head.length);
  return out;
}

export function repoMeta() {
  return {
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
  };
}

/** Records what the write paths announce, so a test can count events without delivering them. */
export function recorder() {
  const events: WebhookEventInput[] = [];
  const webhooks = {
    emit(input: WebhookEventInput) {
      events.push(input);
    },
  } as unknown as WebhookDispatcher;
  const of = (event: string) => events.filter((entry) => entry.event === event);
  return { events, webhooks, of };
}

export async function contentsFixture() {
  const dir = mkdtempSync(join(tmpdir(), "korrekt-commit-events-"));
  dirs.push(dir);
  const store = createJsonlStore({ dataDir: dir, lock: false });
  await store.repositories.put(repoMeta(), 0);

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
        refs: [{ name: "refs/heads/main", objectId: OLD }],
        defaultBranch: "refs/heads/main",
      };
    },
    async listTree(_key: string, objectId: string) {
      // The commit Korrekt made carries the same tree plus the pipeline, so the trigger
      // reads a real pipeline from it.
      if (objectId === OLD || objectId === NEW) {
        return {
          entries: [
            { path: "README.md", kind: "blob" as const, objectId: README },
            { path: ".korrekt", kind: "tree" as const, objectId: KORREKT_DIR },
          ],
          truncated: false,
        };
      }
      if (objectId === KORREKT_DIR) {
        return {
          entries: [{ path: "ci.yml", kind: "blob" as const, objectId: CI_BLOB }],
          truncated: false,
        };
      }
      return { entries: [], truncated: false };
    },
    async getObject(_key: string, objectId: string) {
      if (objectId === CI_BLOB) return blob(PIPELINE);
      throw new EnrouteError(5, "no such object");
    },
    async createCommit() {
      return { commitId: NEW, treeId: TREE };
    },
  } as unknown as EnrouteClient;

  const { events, webhooks, of } = recorder();
  const deps: ApiDeps = {
    enroute,
    store,
    registry: {
      has: () => true,
      ready: () => true,
      noteDeleted: () => {},
      noteCreated: () => {},
    } as never,
    publicUrl: "http://github.localhost",
    apiBaseUrl: "http://github.localhost/api/v3",
    ghesVersion: "3.13.0",
    tokenSecret: TOKEN_SECRET,
    now: () => NOW,
    webhooks,
  };

  const token = mintToken(
    {
      sub: "user-1",
      login: "octocat",
      name: "Octo Cat",
      email: "octocat@example.com",
      groups: ["korrekt:acme:write"],
      exp: NOW + 3600,
      iat: NOW,
      jti: crypto.randomUUID(),
    },
    TOKEN_SECRET,
  );
  const api = createApiV3(deps);
  // `createApiV3` is mounted at `/api/v3` by `createApp`; here the routes are the root.
  const request = (path: string, init: RequestInit = {}) =>
    api.request(`http://github.localhost${path}`, {
      ...init,
      headers: {
        authorization: `Bearer ${token}`,
        ...(init.body ? { "content-type": "application/json" } : {}),
        ...(init.headers ?? {}),
      },
    });

  return { store, deps, request, events, of };
}

export async function mergeFixture() {
  const dir = mkdtempSync(join(tmpdir(), "korrekt-commit-events-merge-"));
  dirs.push(dir);
  const store = createJsonlStore({ dataDir: dir, lock: false });
  await store.repositories.put(repoMeta(), 0);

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
          { name: "refs/heads/main", objectId: OLD },
          { name: "refs/heads/feature", objectId: HEAD },
        ],
        defaultBranch: "refs/heads/main",
      };
    },
    async isAncestor(_key: string, ancestor: string, descendant: string) {
      return ancestor === OLD && (descendant === HEAD || descendant === OLD);
    },
    async listCommits() {
      return {
        commits: [
          {
            id: HEAD,
            parentIds: [OLD],
            treeId: TREE,
            author: { name: "Hubot", email: "hubot@example.com", timestamp: NOW },
            committer: { name: "Hubot", email: "hubot@example.com", timestamp: NOW },
            summary: "Change a file",
            body: "",
          },
        ],
        nextPageToken: "",
      };
    },
    async getObject(_key: string, objectId: string) {
      if (objectId === TREE) return { header: { kind: "tree" as const, size: 0 }, data: rawTree() };
      if (objectId === CI_BLOB) return blob(PIPELINE);
      return blob("new\n");
    },
    async listTree(_key: string, objectId: string) {
      if (objectId === NEW) {
        return {
          entries: [{ path: ".korrekt", kind: "tree" as const, objectId: KORREKT_DIR }],
          truncated: false,
        };
      }
      if (objectId === KORREKT_DIR) {
        return {
          entries: [{ path: "ci.yml", kind: "blob" as const, objectId: CI_BLOB }],
          truncated: false,
        };
      }
      return { entries: [], truncated: false };
    },
    async diffCommit() {
      return { changes: [{ path: "a.ts", newObjectId: CHANGED }], truncated: false };
    },
    async createCommit() {
      return { commitId: NEW, treeId: TREE };
    },
    async updateRefs(_key: string, updates: Array<{ refname: string }>) {
      return updates.map((update) => ({ refname: update.refname }));
    },
  } as unknown as EnrouteClient;

  const { events, webhooks, of } = recorder();
  const deps: ApiDeps = {
    enroute,
    store,
    registry: {} as never,
    publicUrl: "http://github.localhost",
    apiBaseUrl: "http://github.localhost/api/v3",
    ghesVersion: "3.13.0",
    tokenSecret: TOKEN_SECRET,
    now: () => NOW,
    webhooks,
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
    baseSha: OLD,
    createdAt: NOW,
    updatedAt: NOW,
  };
  await store.repo("acme/widgets").pulls.put(pull, 0);
  return { store, deps, pull, events, of };
}

/** Waits for the fire-and-forget trigger, which starts a run after the request has answered. */
export async function runs(
  store: Awaited<ReturnType<typeof contentsFixture>>["store"],
  expected: number,
) {
  for (let attempt = 0; attempt < 100; attempt++) {
    const listed = await store.repo("acme/widgets").runs.list();
    if (listed.length >= expected) return listed;
    await Bun.sleep(10);
  }
  return store.repo("acme/widgets").runs.list();
}
