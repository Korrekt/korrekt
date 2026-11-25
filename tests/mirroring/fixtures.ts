import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../../src/app";
import type { ApiDeps } from "../../src/api/v3/helpers";
import { MIRROR_TICK_SECONDS, mirrorPushRefusal, runDueMirrors } from "../../src/api/v3/mirror";
import type {
  EnrouteClient,
  FetchFromRemoteInput,
  RefFetchOutcome,
} from "../../src/enroute/api/client";
import { createJsonlStore } from "../../src/store/store";
import type { MirrorRecord, RepositoryMeta } from "../../src/store/types";
import { mintToken } from "../../src/enroute/hooks/token";

export const NOW = 1_700_000_000;
export const UPSTREAM = "https://github.com/acme/widgets.git";
export const PASSWORD = "hunter2-do-not-return-me";

export const dirs: string[] = [];

export function cleanup(): void {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
}

export interface Harness {
  request: (path: string, init?: RequestInit) => Promise<Response>;
  store: ReturnType<typeof createJsonlStore>;
  calls: FetchFromRemoteInput[];
  setFetch: (fn: (input: FetchFromRemoteInput) => Promise<RefFetchOutcome[]>) => void;
  mirror: () => Promise<MirrorRecord | undefined>;
  /** The default branch Enroute itself holds, which is what a clone checks out. */
  enrouteDefaultBranch: () => string;
}

export async function harness(): Promise<Harness> {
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

export async function json<T = any>(response: Response): Promise<T> {
  return (await response.json()) as T;
}

export const CONFIGURE = {
  upstream: UPSTREAM,
  prefixes: ["refs/heads/", "refs/tags/"],
  interval_seconds: 900,
  credentials: { username: "x-access-token", password: PASSWORD },
};
