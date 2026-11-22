import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createApiV3 } from "../src/api/v3";
import type { ApiDeps } from "../src/api/v3/helpers";
import { mergePullRequest } from "../src/api/v3/pulls";
import type { EnrouteClient } from "../src/enroute/api/client";
import { EnrouteError } from "../src/enroute/grpc/status";
import { mintToken } from "../src/enroute/hooks/token";
import { createJsonlStore } from "../src/store/store";
import type { Actor, PullRecord } from "../src/store/types";
import type { WebhookDispatcher, WebhookEventInput } from "../src/webhooks/deliver";

const NOW = 1_700_000_000;
const TOKEN_SECRET = "commit-events-token-secret";
/** The base tip, which is what a merge is written on. */
const OLD = "1".repeat(40);
/** The pull request's head. */
const HEAD = "2".repeat(40);
/** The commit Korrekt makes. */
const NEW = "3".repeat(40);
const README = "4".repeat(40);
const KORREKT_DIR = "5".repeat(40);
const CI_BLOB = "6".repeat(40);
const TREE = "7".repeat(40);
const CHANGED = "8".repeat(40);

const PIPELINE = [
  "jobs:",
  "  build:",
  "    image: alpine:3.20",
  "    steps:",
  "      - run: echo build",
].join("\n");

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function blob(text: string) {
  const data = new TextEncoder().encode(text);
  return { header: { kind: "blob" as const, size: data.length }, data };
}

/** Git's tree object, for `readTreeModes` during a squash merge. */
function rawTree(): Uint8Array {
  const head = new TextEncoder().encode("100644 a.ts\0");
  const oid = new Uint8Array(20).fill(0xab);
  const out = new Uint8Array(head.length + oid.length);
  out.set(head, 0);
  out.set(oid, head.length);
  return out;
}

function repoMeta() {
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
function recorder() {
  const events: WebhookEventInput[] = [];
  const webhooks = {
    emit(input: WebhookEventInput) {
      events.push(input);
    },
  } as unknown as WebhookDispatcher;
  const of = (event: string) => events.filter((entry) => entry.event === event);
  return { events, webhooks, of };
}

async function contentsFixture() {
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

async function mergeFixture() {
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
async function runs(store: Awaited<ReturnType<typeof contentsFixture>>["store"], expected: number) {
  for (let attempt = 0; attempt < 100; attempt++) {
    const listed = await store.repo("acme/widgets").runs.list();
    if (listed.length >= expected) return listed;
    await Bun.sleep(10);
  }
  return store.repo("acme/widgets").runs.list();
}

describe("commits Korrekt makes announce themselves", () => {
  test("a contents write emits one push with both tips and starts the pipeline", async () => {
    const { store, request, of } = await contentsFixture();

    const written = await request("/repos/acme/widgets/contents/README.md", {
      method: "PUT",
      body: JSON.stringify({
        message: "docs: say more",
        content: Uint8Array.from(new TextEncoder().encode("# widgets\nmore\n")).toBase64(),
        sha: README,
      }),
    });
    expect(written.status).toBe(200);

    const pushes = of("push");
    expect(pushes).toHaveLength(1);
    const data = pushes[0]!.data as {
      ref: string;
      before: string;
      after: string;
      commits: Array<{ id: string }>;
      head_commit: { id: string; message: string; author: { username: string } } | null;
      pusher: { name: string; email: string };
      compare: string;
    };
    expect(data.ref).toBe("refs/heads/main");
    expect(data.before).toBe(OLD);
    expect(data.after).toBe(NEW);
    expect(data.commits.map((commit) => commit.id)).toEqual([NEW]);
    expect(data.head_commit?.id).toBe(NEW);
    expect(data.head_commit?.message).toBe("docs: say more");
    expect(data.head_commit?.author.username).toBe("octocat");
    expect(data.pusher).toEqual({ name: "Octo Cat", email: "octocat@example.com" });
    expect(data.compare).toBe(`http://github.localhost/acme/widgets/compare/${OLD}...${NEW}`);

    const started = await runs(store, 1);
    expect(started).toHaveLength(1);
    expect(started[0]!.sha).toBe(NEW);
    expect(started[0]!.ref).toBe("refs/heads/main");
    expect(started[0]!.event).toBe("push");
  });

  test("a refused write announces nothing and starts nothing", async () => {
    const { store, request, events } = await contentsFixture();

    const stale = await request("/repos/acme/widgets/contents/README.md", {
      method: "PUT",
      body: JSON.stringify({
        message: "docs: say more",
        content: Uint8Array.from(new TextEncoder().encode("# widgets\n")).toBase64(),
        sha: "f".repeat(40),
      }),
    });
    expect(stale.status).toBe(409);
    expect(events).toHaveLength(0);
    // The trigger is fire-and-forget; give it the same window a real one would have.
    await Bun.sleep(50);
    expect(await store.repo("acme/widgets").runs.list()).toHaveLength(0);
  });

  test("a merge emits the push as well as the closed pull request, and runs CI once", async () => {
    const { store, deps, pull, of } = await mergeFixture();
    const actor: Actor = { sub: "user-1", login: "octocat", name: "Octo Cat" };

    const merged = await mergePullRequest(deps, "acme/widgets", pull, actor);
    expect(merged.ok).toBe(true);
    if (!merged.ok) return;

    const pushes = of("push");
    expect(pushes).toHaveLength(1);
    const data = pushes[0]!.data as {
      ref: string;
      before: string;
      after: string;
      head_commit: { id: string; message: string } | null;
    };
    expect(data.ref).toBe("refs/heads/main");
    expect(data.before).toBe(OLD);
    expect(data.after).toBe(merged.commitId);
    expect(data.head_commit?.id).toBe(merged.commitId);
    // The commit's own message, trailer included, not a second rendering of the title.
    expect(data.head_commit?.message.startsWith("Change a file (#7)")).toBe(true);

    const closed = of("pull_request");
    expect(closed).toHaveLength(1);
    expect(closed[0]!.action).toBe("closed");

    const started = await runs(store, 1);
    await Bun.sleep(50);
    const settled = await store.repo("acme/widgets").runs.list();
    expect(started).toHaveLength(1);
    expect(settled).toHaveLength(1);
    expect(settled[0]!.sha).toBe(merged.commitId);
  });
});
