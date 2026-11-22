import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createApp } from "../src/app";
import type { ApiDeps } from "../src/api/v3/helpers";
import { MIRROR_TICK_SECONDS, mirrorPushRefusal, runDueMirrors } from "../src/api/v3/mirror";
import type {
  EnrouteClient,
  FetchFromRemoteInput,
  RefFetchOutcome,
} from "../src/enroute/api/client";
import { createJsonlStore } from "../src/store/store";
import type { MirrorRecord, RepositoryMeta } from "../src/store/types";
import { mintToken } from "../src/enroute/hooks/token";

const NOW = 1_700_000_000;
const UPSTREAM = "https://github.com/acme/widgets.git";
const PASSWORD = "hunter2-do-not-return-me";

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

interface Harness {
  request: (path: string, init?: RequestInit) => Promise<Response>;
  store: ReturnType<typeof createJsonlStore>;
  calls: FetchFromRemoteInput[];
  setFetch: (fn: (input: FetchFromRemoteInput) => Promise<RefFetchOutcome[]>) => void;
  mirror: () => Promise<MirrorRecord | undefined>;
  /** The default branch Enroute itself holds, which is what a clone checks out. */
  enrouteDefaultBranch: () => string;
}

async function harness(): Promise<Harness> {
  const dir = mkdtempSync(join(tmpdir(), "korrekt-mirror-"));
  dirs.push(dir);

  const store = createJsonlStore({ dataDir: dir, lock: false });
  const meta: RepositoryMeta = {
    id: "acme/widgets",
    key: "acme/widgets",
    description: "Widgets",
    private: false,
    archived: false,
    defaultBranch: "main",
    createdAt: NOW,
    updatedAt: NOW,
    createdBy: { sub: "user-1", login: "octocat" },
    version: 1,
  };
  await store.repositories.put(meta, 0);

  const calls: FetchFromRemoteInput[] = [];
  let fetchImpl: (input: FetchFromRemoteInput) => Promise<RefFetchOutcome[]> = async () => [
    { ref: "refs/heads/main", status: "STATUS_UPDATED" },
  ];

  // The refs a fetch actually landed. A fresh repository holds none: the branches only
  // exist because an upstream brought them, which is the case adoption is about.
  const refs = new Set<string>();

  // The default branch Enroute itself holds: read only when a create names it, exactly as
  // the contract says, and cleared with the repository.
  let enrouteDefaultBranch = "refs/heads/main";

  const enroute = {
    async getRepository(key: string) {
      return {
        key,
        defaultBranch: enrouteDefaultBranch,
        lastPush: NOW,
        objectFormat: "sha1" as const,
      };
    },
    async createRepository(input: { key: string; defaultBranch?: string }) {
      if (input.defaultBranch) enrouteDefaultBranch = input.defaultBranch;
      return {
        key: input.key,
        defaultBranch: enrouteDefaultBranch,
        lastPush: NOW,
        objectFormat: "sha1" as const,
      };
    },
    async deleteRepository() {
      refs.clear();
    },
    async listRefs(_key: string, prefixes?: string[]) {
      const matching = [...refs].filter(
        (ref) => !prefixes || prefixes.some((prefix) => ref.startsWith(prefix)),
      );
      return {
        defaultBranch: "refs/heads/main",
        refs: matching.map((name) => ({ name, objectId: "f".repeat(40) })),
      };
    },
    async fetchFromRemote(input: FetchFromRemoteInput) {
      calls.push(input);
      const outcomes = await fetchImpl(input);
      for (const outcome of outcomes) {
        if (outcome.status === "STATUS_UPDATED") refs.add(outcome.ref);
        if (outcome.status === "STATUS_DELETED") refs.delete(outcome.ref);
      }
      return outcomes;
    },
  } as unknown as EnrouteClient;

  const deps: ApiDeps = {
    enroute,
    store,
    registry: {
      ready: () => true,
      has: (key) => key === "acme/widgets",
      keys: () => ["acme/widgets"],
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
    tokenSecret: "test-secret",
    now: () => NOW,
  };

  const app = createApp({
    hooksUrl: "http://app:3000/api/enroute/hooks",
    getHookPublicKey: () => undefined,
    now: () => NOW,
    authorize: { tokenSecret: "test-secret" },
    api: { deps, apiHost: "api.github.localhost", publicUrl: "http://github.localhost" },
  });

  const token = mintToken(
    {
      sub: "user-1",
      login: "octocat",
      groups: ["korrekt:acme:write"],
      exp: NOW + 3600,
      iat: NOW,
      jti: "j-1",
    },
    "test-secret",
  );

  return {
    request: async (path, init = {}) =>
      app.request(path, {
        ...init,
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
          ...(init.headers as Record<string, string> | undefined),
        },
      }),
    store,
    calls,
    enrouteDefaultBranch: () => enrouteDefaultBranch,
    setFetch: (fn) => {
      fetchImpl = fn;
    },
    mirror: async () => (await store.repositories.get("acme/widgets"))?.mirror,
  };
}

async function json<T = any>(response: Response): Promise<T> {
  return (await response.json()) as T;
}

const CONFIGURE = {
  upstream: UPSTREAM,
  prefixes: ["refs/heads/", "refs/tags/"],
  interval_seconds: 900,
  credentials: { username: "x-access-token", password: PASSWORD },
};

describe("pull mirroring (D44)", () => {
  test("setting a mirror records it, and the API never returns the credentials", async () => {
    const { request, mirror } = await harness();

    const response = await request("/api/v3/repos/acme/widgets/mirror", {
      method: "PUT",
      body: JSON.stringify(CONFIGURE),
    });
    expect(response.status).toBe(200);

    const body = await json(response);
    expect(body.upstream).toBe(UPSTREAM);
    expect(body.prefixes).toEqual(["refs/heads/", "refs/tags/"]);
    expect(body.interval_seconds).toBe(900);
    // The only signal a credential exists: has_credentials, never the credential.
    expect(body.has_credentials).toBe(true);
    // The mirror is what makes the repository read-only for clients, so the state says so.
    expect(body.read_only).toBe(true);
    expect(JSON.stringify(body)).not.toContain(PASSWORD);

    // On the record, so the fetch can hand it to Enroute.
    const record = await mirror();
    expect(record?.upstream).toBe(UPSTREAM);
    expect(record?.credentials).toEqual({
      kind: "basic",
      username: "x-access-token",
      password: PASSWORD,
    });
    expect(record?.lastRun).toBeUndefined();

    const state = await request("/api/v3/repos/acme/widgets/mirror");
    expect(state.status).toBe(200);
    const read = await state.text();
    expect(read).toContain(UPSTREAM);
    expect(read).not.toContain(PASSWORD);
  });

  test("a push to a mirrored repository is refused with the upstream named", () => {
    // The authorize hook is where every write is answered, so this is the copy it returns as
    // DENIAL_FORBIDDEN's `help`; git prints `help` as `remote:` lines on the failed push.
    // Refusing is what D44 requires: accepting the push would let the next fetch rewind it.
    const message = mirrorPushRefusal(UPSTREAM);

    expect(message).toContain(UPSTREAM);
    expect(message).toContain("read-only mirror");
    // It says what to do instead, not only that the push failed.
    expect(message).toContain("Push there");
    expect(message).toContain("clear the mirror");
  });

  test("a fetch records a rejected ref and still reports the refs that landed", async () => {
    const { request, setFetch, calls, mirror } = await harness();

    await request("/api/v3/repos/acme/widgets/mirror", {
      method: "PUT",
      body: JSON.stringify(CONFIGURE),
    });

    // One ref lands, one is refused, one is deleted. A mirror that stopped on the bad ref
    // would stay stale forever, so the refusal is an outcome and not a failed call.
    setFetch(async () => [
      { ref: "refs/heads/main", status: "STATUS_UPDATED", newObjectId: "a".repeat(40) },
      {
        ref: "refs/heads/rewritten",
        status: "STATUS_REJECTED",
        message: "the ref moved while the fetch ran",
      },
      { ref: "refs/tags/gone", status: "STATUS_DELETED", oldObjectId: "b".repeat(40) },
    ]);

    const response = await request("/api/v3/repos/acme/widgets/mirror/fetch", {
      method: "POST",
    });
    expect(response.status).toBe(200);

    const body = await json(response);
    expect(body.outcome.changed).toEqual([
      { ref: "refs/heads/main", change: "updated" },
      { ref: "refs/tags/gone", change: "deleted" },
    ]);
    expect(body.outcome.rejected).toEqual([
      { ref: "refs/heads/rewritten", message: "the ref moved while the fetch ran" },
    ]);
    expect(body.last_run.rejected).toEqual([
      { ref: "refs/heads/rewritten", message: "the ref moved while the fetch ran" },
    ]);
    expect(body.consecutive_failures).toBe(0);

    // The call carried the configuration, and the credential Enroute needs, once per fetch.
    expect(calls).toHaveLength(1);
    expect(calls[0]?.upstream).toBe(UPSTREAM);
    expect(calls[0]?.prefixes).toEqual(["refs/heads/", "refs/tags/"]);
    expect(calls[0]?.credentials).toEqual({
      username: "x-access-token",
      password: PASSWORD,
    });
    expect((await mirror())?.lastRun?.rejected).toHaveLength(1);
  });

  // An upstream that calls its default branch `master`, mirrored into a repository created
  // as `main`: without adopting it, HEAD points at a ref that does not exist and a clone
  // checks out nothing.
  test("a fetch adopts the upstream's default branch when this repository's is absent", async () => {
    const { request, setFetch, store, enrouteDefaultBranch } = await harness();

    await request("/api/v3/repos/acme/widgets/mirror", {
      method: "PUT",
      body: JSON.stringify(CONFIGURE),
    });

    setFetch(async () => [
      { ref: "refs/heads/master", status: "STATUS_UPDATED", newObjectId: "c".repeat(40) },
    ]);

    const response = await request("/api/v3/repos/acme/widgets/mirror/fetch", {
      method: "POST",
    });
    expect(response.status).toBe(200);
    expect((await json(response)).outcome.default_branch).toBe("master");
    expect((await store.repositories.get("acme/widgets"))?.defaultBranch).toBe("master");

    // Adopting is not enough: Enroute's HEAD has to move too, and the only way is to create
    // the repository again with the branch the fetch brought. Without that, `git clone`
    // warns that HEAD refers to a nonexistent ref and checks nothing out.
    expect(enrouteDefaultBranch()).toBe("refs/heads/master");
  });

  test("a fetch leaves the default branch alone when this repository's exists", async () => {
    const { request, setFetch, store } = await harness();

    await request("/api/v3/repos/acme/widgets/mirror", {
      method: "PUT",
      body: JSON.stringify(CONFIGURE),
    });

    setFetch(async () => [
      { ref: "refs/heads/main", status: "STATUS_UPDATED", newObjectId: "d".repeat(40) },
      { ref: "refs/heads/master", status: "STATUS_UPDATED", newObjectId: "e".repeat(40) },
    ]);

    await request("/api/v3/repos/acme/widgets/mirror/fetch", { method: "POST" });
    expect((await store.repositories.get("acme/widgets"))?.defaultBranch).toBe("main");
  });

  test("a second fetch for the same repository while one is in flight is refused, not queued", async () => {
    const { request, setFetch } = await harness();
    await request("/api/v3/repos/acme/widgets/mirror", {
      method: "PUT",
      body: JSON.stringify(CONFIGURE),
    });

    // Skipped, not queued: the next tick is soon enough, and two fetches writing the same
    // refs would only duplicate the work. The route answers 409 so a person learns it.
    let release: (outcomes: RefFetchOutcome[]) => void = () => {};
    let started = () => {};
    const began = new Promise<void>((resolve) => {
      started = resolve;
    });
    setFetch(async () => {
      started();
      return await new Promise<RefFetchOutcome[]>((resolve) => {
        release = resolve;
      });
    });

    const first = request("/api/v3/repos/acme/widgets/mirror/fetch", { method: "POST" });
    await began;

    const second = await request("/api/v3/repos/acme/widgets/mirror/fetch", {
      method: "POST",
    });
    expect(second.status).toBe(409);
    expect((await json(second)).message).toContain("already running");

    release([{ ref: "refs/heads/main", status: "STATUS_UPDATED" }]);
    expect((await first).status).toBe(200);
  });

  test("an unreachable upstream is a recorded error, not a stale mirror that looks current", async () => {
    const { request, setFetch, mirror } = await harness();
    await request("/api/v3/repos/acme/widgets/mirror", {
      method: "PUT",
      body: JSON.stringify(CONFIGURE),
    });

    setFetch(async () => {
      throw new Error("UNAVAILABLE: connection refused");
    });

    const response = await request("/api/v3/repos/acme/widgets/mirror/fetch", {
      method: "POST",
    });
    expect(response.status).toBe(502);
    expect((await json(response)).message).toContain("failed");

    const record = await mirror();
    expect(record?.lastRun?.error).toContain("connection refused");
    expect(record?.consecutiveFailures).toBe(1);
  });

  test("the timer fetches only what is due, and a fetch leaves the project untouched", async () => {
    const { request, store, calls } = await harness();
    await request("/api/v3/repos/acme/widgets/mirror", {
      method: "PUT",
      body: JSON.stringify({ ...CONFIGURE, interval_seconds: 3600 }),
    });

    const deps = {
      enroute: {
        fetchFromRemote: async (input: FetchFromRemoteInput) => {
          calls.push(input);
          return [{ ref: "refs/heads/main", status: "STATUS_UPDATED" as const }];
        },
      } as unknown as EnrouteClient,
      store,
      now: () => NOW,
    };

    // Configured and never run: due immediately, so setting a mirror and waiting a minute is
    // enough to learn whether it works.
    expect(await runDueMirrors(deps)).toHaveLength(1);
    // Just ran, and the interval is an hour.
    expect(await runDueMirrors(deps)).toHaveLength(0);
    expect(calls).toHaveLength(1);

    // A fetch is not a person editing: `updatedAt` is still the project's own timestamp.
    expect((await store.repositories.get("acme/widgets"))?.updatedAt).toBe(NOW);
  });

  test("clearing a mirror stops the fetch and the record carries no upstream", async () => {
    const { request, mirror } = await harness();
    await request("/api/v3/repos/acme/widgets/mirror", {
      method: "PUT",
      body: JSON.stringify(CONFIGURE),
    });

    const cleared = await request("/api/v3/repos/acme/widgets/mirror", { method: "DELETE" });
    expect(cleared.status).toBe(204);
    expect(await mirror()).toBeUndefined();

    const state = await request("/api/v3/repos/acme/widgets/mirror");
    expect(state.status).toBe(404);
  });

  test("a mirror that is not configured cannot be triggered", async () => {
    const { request } = await harness();
    const response = await request("/api/v3/repos/acme/widgets/mirror/fetch", {
      method: "POST",
    });
    expect(response.status).toBe(409);
  });

  test("an invalid configuration is refused where it is typed", async () => {
    const { request, mirror } = await harness();

    const badUrl = await request("/api/v3/repos/acme/widgets/mirror", {
      method: "PUT",
      body: JSON.stringify({ ...CONFIGURE, upstream: "ssh://git@example.com/acme/widgets.git" }),
    });
    expect(badUrl.status).toBe(422);

    const withPassword = await request("/api/v3/repos/acme/widgets/mirror", {
      method: "PUT",
      body: JSON.stringify({ ...CONFIGURE, upstream: "https://user:pw@example.com/a.git" }),
    });
    expect(withPassword.status).toBe(422);

    const emptyPrefixes = await request("/api/v3/repos/acme/widgets/mirror", {
      method: "PUT",
      body: JSON.stringify({ ...CONFIGURE, prefixes: [] }),
    });
    expect(emptyPrefixes.status).toBe(422);

    expect(await mirror()).toBeUndefined();
  });

  test("the timer tick is a minute", () => {
    // The number index.ts wires its timer with; the per-mirror interval decides what runs.
    expect(MIRROR_TICK_SECONDS).toBe(60);
  });
});
