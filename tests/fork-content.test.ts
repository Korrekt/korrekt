import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createApp } from "../src/app";
import type { ApiDeps } from "../src/api/v3/helpers";
import { copyParentInto } from "../src/api/v3/repos";
import type {
  EnrouteClient,
  FetchFromRemoteInput,
  RefFetchOutcome,
} from "../src/enroute/api/client";
import { mintToken, verifyToken } from "../src/enroute/hooks/token";
import { createJsonlStore } from "../src/store/store";

const NOW = 1_700_000_000;
const SECRET = "fork-copy-secret";
const PARENT = "acme/widgets";
const FORK = "hubot/widgets";

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

async function json<T = any>(response: Response): Promise<T> {
  return (await response.json()) as T;
}

function tokenFor(login: string, groups: string[]): string {
  return mintToken(
    { sub: `user-${login}`, login, groups, exp: NOW + 3600, iat: NOW, jti: crypto.randomUUID() },
    SECRET,
  );
}

interface Harness {
  deps: ApiDeps;
  store: ReturnType<typeof createJsonlStore>;
  /** Every `FetchFromRemote` the app asked for, in order. */
  calls: FetchFromRemoteInput[];
  setFetch: (fn: (input: FetchFromRemoteInput) => Promise<RefFetchOutcome[]>) => void;
  fork: (body?: Record<string, unknown>) => Promise<Response>;
  refsOf: (key: string) => string[];
}

/**
 * The smallest Enroute that can be copied into: it holds refs per repository key, which is
 * what a fork is judged by. A copy that "worked" must leave the fork's refs where the parent's
 * are, and an empty fork must stay empty when the copy fails — neither is observable in a fake
 * that only counts calls.
 */
function harness(): Harness {
  const dir = mkdtempSync(join(tmpdir(), "korrekt-fork-copy-"));
  dirs.push(dir);

  const store = createJsonlStore({ dataDir: dir, lock: false });
  store.repositories.put(
    {
      id: PARENT,
      key: PARENT,
      description: "Widgets",
      private: false,
      archived: false,
      defaultBranch: "main",
      createdAt: NOW,
      updatedAt: NOW,
      createdBy: { sub: "user-octocat", login: "octocat" },
      version: 1,
    },
    0,
  );

  const repositories = new Map<string, { key: string; defaultBranch: string }>([
    [PARENT, { key: PARENT, defaultBranch: "refs/heads/main" }],
  ]);
  const refs = new Map<string, Map<string, string>>([
    [
      PARENT,
      new Map([
        ["refs/heads/main", "1".repeat(40)],
        ["refs/heads/topic", "2".repeat(40)],
        ["refs/tags/v1.0.0", "3".repeat(40)],
      ]),
    ],
  ]);

  const calls: FetchFromRemoteInput[] = [];

  /** What a real copy would land: the parent's refs, written into the fork. */
  const copyEverything = async (input: FetchFromRemoteInput): Promise<RefFetchOutcome[]> => {
    const source = refs.get(PARENT) ?? new Map<string, string>();
    return [...source.entries()].map(([ref, objectId]) => ({
      ref,
      newObjectId: objectId,
      status: "STATUS_UPDATED" as const,
    }));
  };
  let fetchImpl = copyEverything;

  const enroute = {
    async createRepository(input: { key: string; defaultBranch?: string }) {
      const repo = {
        key: input.key,
        defaultBranch: input.defaultBranch ?? "refs/heads/main",
        lastPush: NOW,
        objectFormat: "sha1" as const,
      };
      repositories.set(input.key, repo);
      refs.set(input.key, new Map());
      return repo;
    },
    async getRepository(key: string) {
      const repo = repositories.get(key);
      if (!repo) throw new Error("no such repository");
      return { ...repo, lastPush: NOW, objectFormat: "sha1" as const };
    },
    async listRepositories() {
      return { repositories: [...repositories.values()], nextPageToken: "" };
    },
    async listAllRepositories() {
      return [...repositories.values()];
    },
    async deleteRepository(key: string) {
      repositories.delete(key);
      refs.delete(key);
    },
    async listRefs(key: string, prefixes?: string[]) {
      const held = refs.get(key) ?? new Map<string, string>();
      const listed = [...held.entries()]
        .filter(([ref]) => !prefixes || prefixes.some((prefix) => ref.startsWith(prefix)))
        .map(([name, objectId]) => ({ name, objectId }));
      return {
        refs: listed,
        defaultBranch: repositories.get(key)?.defaultBranch ?? "refs/heads/main",
      };
    },
    async fetchFromRemote(input: FetchFromRemoteInput) {
      calls.push(input);
      const outcomes = await fetchImpl(input);
      const target = refs.get(input.key) ?? new Map<string, string>();
      for (const outcome of outcomes) {
        if (outcome.status === "STATUS_UPDATED") {
          target.set(outcome.ref, outcome.newObjectId ?? "0");
        }
        if (outcome.status === "STATUS_DELETED") target.delete(outcome.ref);
      }
      refs.set(input.key, target);
      return outcomes;
    },
    close() {},
  } as unknown as EnrouteClient;

  const deps: ApiDeps = {
    enroute,
    store,
    registry: {
      ready: () => true,
      has: (key: string) => repositories.has(key),
      keys: () => [...repositories.keys()],
      refresh: async () => {},
      start: () => {},
      stop: () => {},
      noteCreated: () => {},
      noteDeleted: () => {},
      lastError: () => undefined,
    },
    publicUrl: "http://github.localhost",
    apiBaseUrl: "http://api.github.localhost",
    ghesVersion: "3.13.0",
    tokenSecret: SECRET,
    now: () => NOW,
  };

  const app = createApp({
    hooksUrl: "http://app:3000/api/enroute/hooks",
    getHookPublicKey: () => undefined,
    now: () => NOW,
    authorize: { tokenSecret: SECRET },
    api: { deps, apiHost: "api.github.localhost", publicUrl: "http://github.localhost" },
  });

  const hubot = tokenFor("hubot", ["korrekt:hubot:write"]);

  return {
    deps,
    store,
    calls,
    setFetch: (fn) => {
      fetchImpl = fn;
    },
    fork: async (body: Record<string, unknown> = {}) =>
      app.request(`/api/v3/repos/${PARENT}/forks`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${hubot}` },
        body: JSON.stringify(body),
      }),
    refsOf: (key) => [...(refs.get(key)?.keys() ?? [])].sort(),
  };
}

describe("a fork is filled from its parent (D46)", () => {
  test("asks Enroute to fetch the parent from this deployment's own Git listener", async () => {
    const { fork, calls, refsOf } = harness();

    const response = await fork();
    expect(response.status).toBe(201);

    // One fetch, into the fork, from the parent's own URL on the internal network — not the
    // public URL, which is the proxy the browser uses.
    expect(calls).toHaveLength(1);
    const call = calls[0]!;
    expect(call.key).toBe(FORK);
    expect(call.upstream).toBe("http://enroute:8080/acme/widgets.git");
    // Branches and tags are what a clone needs; the parent's review refs are not the fork's.
    expect(call.prefixes).toEqual(["refs/heads/", "refs/tags/"]);

    // The fork holds the parent's refs, which is the whole point: the clone that follows
    // `gh repo fork --clone` finds history.
    expect(refsOf(FORK)).toEqual(["refs/heads/main", "refs/heads/topic", "refs/tags/v1.0.0"]);
  });

  test("the copy presents a credential for the parent and for nothing else", async () => {
    const { fork, calls, store, deps } = harness();

    expect((await fork()).status).toBe(201);
    const credential = calls[0]?.credentials as { token: string } | undefined;
    expect(credential?.token).toBeString();

    const verified = verifyToken(credential!.token, SECRET, NOW);
    expect(verified.ok).toBe(true);
    if (!verified.ok) return;
    // D43's claim: one repository, no groups, and it cannot push — so a credential that
    // leaked out of the copy could read the parent and nothing else.
    expect(verified.claims.runner).toEqual({ repo: PARENT });
    expect(verified.claims.groups).toEqual([]);
    expect(verified.claims.exp).toBeLessThanOrEqual(NOW + 15 * 60);

    // A fork is writable for its owner: the copy must not leave it looking like a mirror.
    expect(store.repositories.get(FORK)?.mirror).toBeUndefined();
    expect(store.repositories.get(FORK)?.forkOf).toBe(PARENT);

    // The credential is minted for one call: not on the record, not in the audit log.
    const kept =
      JSON.stringify(store.repositories.get(FORK)) + JSON.stringify(store.audit.list());
    expect(kept).not.toContain(credential!.token);
    expect(deps.tokenSecret).toBe(SECRET);
  });

  test("reports what the copy did, including a ref Enroute refused", async () => {
    const { fork, setFetch } = harness();
    setFetch(async () => [
      { ref: "refs/heads/main", status: "STATUS_UPDATED" },
      { ref: "refs/tags/v1.0.0", status: "STATUS_REJECTED", message: "tag is protected" },
    ]);

    const body = await json(await fork());
    expect(body.copy).toEqual({
      status: "copied",
      changed: 1,
      rejected: [{ ref: "refs/tags/v1.0.0", message: "tag is protected" }],
    });
    expect(body.full_name).toBe(FORK);
  });

  test("a copy that fails is said out loud, and the fork is recorded as empty", async () => {
    const { fork, calls, setFetch, refsOf, store } = harness();
    setFetch(async () => {
      // Enroute's own words for the case an operator meets first: the fetch dials a private
      // address and the deployment has not allowed private remotes.
      throw new Error(
        "FAILED_PRECONDITION: enroute is 172.18.0.2, which is not on the public internet",
      );
    });

    const response = await fork();
    // Not a 201 with a warning field: `gh` drops fields it does not know, and the clone that
    // followed would find no history — the silent empty fork D46 exists to remove.
    expect(response.status).toBe(502);
    const body = await json(response);
    expect(body.message).toContain(`${FORK} was created`);
    expect(body.message).toContain("empty");
    expect(body.message).toContain(PARENT);
    expect(body.message).toContain("not on the public internet");
    expect(body.message).toContain("git.allow_private_remotes");
    expect(body.copy).toBeUndefined();

    // Nothing claims history: the fork is empty, and its record says what it is a fork of so
    // the copy can be finished.
    expect(refsOf(FORK)).toEqual([]);
    expect(store.repositories.get(FORK)?.forkOf).toBe(PARENT);

    // The credential the attempt used is not in the answer either.
    const credential = calls[0]?.credentials as { token: string } | undefined;
    expect(body.message).not.toContain(credential!.token);
  });

  test("without a credential there is no copy attempt at all", async () => {
    const { deps, calls } = harness();

    // A deployment with no token secret refuses every request before it reaches this route,
    // so the guard is checked where it lives: no secret means no credential, and no
    // credential means no fetch — never an anonymous one that happens to work while the
    // parent is public.
    deps.tokenSecret = undefined;
    const copied = await copyParentInto(deps, FORK, PARENT);

    expect(copied.ok).toBe(false);
    expect(calls).toHaveLength(0);
    if (copied.ok) return;
    expect(copied.message).toContain("no token secret");
    expect(copied.message).toContain(FORK);
  });

  test("asking again finishes the copy while the fork is empty, and is refused once it is not", async () => {
    const { fork, setFetch, refsOf } = harness();

    setFetch(async () => {
      throw new Error("UNAVAILABLE: connection refused");
    });
    expect((await fork()).status).toBe(502);
    expect(refsOf(FORK)).toEqual([]);

    // The retry: the same request the mirror's fetch is — one idempotent `FetchFromRemote`.
    setFetch(async () => [
      { ref: "refs/heads/main", status: "STATUS_UPDATED" },
      { ref: "refs/heads/topic", status: "STATUS_UPDATED" },
    ]);
    const retried = await fork();
    expect(retried.status).toBe(201);
    expect((await json(retried)).copy).toMatchObject({ status: "copied", changed: 2 });
    expect(refsOf(FORK)).toEqual(["refs/heads/main", "refs/heads/topic"]);

    // Now the fork holds refs of its own, and a fetch would rewind them: refused, not copied.
    expect((await fork()).status).toBe(422);
  });

  test("the listener comes from the setting, and a trailing slash does not change it", async () => {
    const { deps } = harness();

    const copied = await copyParentInto(deps, FORK, PARENT, {
      gitUrl: "http://git.internal:8080/",
    });
    expect(copied.ok).toBe(true);
    expect(copied.upstream).toBe("http://git.internal:8080/acme/widgets.git");
  });
});
