import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../../src/app";
import type { ApiDeps } from "../../src/api/v3/helpers";
import type { EnrouteClient } from "../../src/enroute/api/client";
import type { EnrouteRepository } from "../../src/enroute/api/repository";
import { mintToken } from "../../src/enroute/hooks/token";
import { createJsonlStore } from "../../src/store/store";
import { createSessionService } from "../../src/auth/session";
import type { PullRecord, RepositoryMeta } from "../../src/store/types";

export const NOW = 1_700_000_000;
export const COMMIT = "a".repeat(40);
export const PULL_NUMBER = 7;

export const dirs: string[] = [];

export function cleanup(): void {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
}

export async function json<T = any>(response: Response): Promise<T> {
  return (await response.json()) as T;
}

/** Only what the pull routes reach: refs, merge bases and diffs. */
export function fakeEnroute(): EnrouteClient {
  const repositories = new Map<string, EnrouteRepository>([
    [
      "acme/widgets",
      {
        key: "acme/widgets",
        defaultBranch: "refs/heads/main",
        lastPush: NOW,
        objectFormat: "sha1",
      },
    ],
  ]);

  return {
    async getRepository(key: string) {
      const repo = repositories.get(key);
      if (!repo) throw new Error("no such repository");
      return repo;
    },
    async listRepositories() {
      return { repositories: [...repositories.values()], nextPageToken: "" };
    },
    async listAllRepositories() {
      return [...repositories.values()];
    },
    async listRefs() {
      return {
        refs: [
          { name: "refs/heads/main", objectId: COMMIT },
          { name: "refs/heads/feature", objectId: COMMIT },
        ],
        defaultBranch: "refs/heads/main",
      };
    },
    async isAncestor() {
      return true;
    },
    async findMergeBases() {
      return { baseCommitIds: [COMMIT], exhausted: false };
    },
    async diffCommit() {
      return { changes: [], truncated: false };
    },
    close() {},
  } as unknown as EnrouteClient;
}

export async function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "korrekt-pull-labels-"));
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

  // Seeded directly: the pull's own creation route would need a head branch in Enroute,
  // and this test is about what happens to a pull that already exists.
  const pull: PullRecord = {
    id: String(PULL_NUMBER),
    version: 1,
    number: PULL_NUMBER,
    title: "Add a widget",
    body: "",
    state: "open",
    draft: false,
    author: { sub: "user-1", login: "octocat" },
    headRef: "feature",
    baseRef: "main",
    headSha: COMMIT,
    baseSha: COMMIT,
    createdAt: NOW,
    updatedAt: NOW,
  };
  await store.repo("acme/widgets").pulls.put(pull, 0);

  const deps: ApiDeps = {
    enroute: fakeEnroute(),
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

  const session = createSessionService({
    secret: "session-secret",
    publicUrl: "http://github.localhost",
    isRevoked: (jti) => store.revocations.has(jti),
  });

  const app = createApp({
    hooksUrl: "http://app:3000/api/enroute/hooks",
    getHookPublicKey: () => undefined,
    now: () => NOW,
    authorize: { tokenSecret: "test-secret" },
    api: { deps, apiHost: "api.github.localhost", publicUrl: "http://github.localhost" },
    web: {
      deps,
      session,
      sessionSecret: "session-secret",
      tokenSecret: "test-secret",
      publicUrl: "http://github.localhost",
      now: () => NOW,
    },
  });

  const token = mintToken(
    {
      sub: "user-1",
      login: "octocat",
      name: "Octo Cat",
      email: "octocat@example.com",
      groups: ["korrekt:acme:write"],
      exp: NOW + 3600,
      iat: NOW,
      jti: "j-1",
    },
    "test-secret",
  );

  const request = (path: string, init: RequestInit = {}) =>
    app.request(path, {
      ...init,
      headers: {
        authorization: `Bearer ${token}`,
        ...(init.headers as Record<string, string> | undefined),
      },
    });

  const base = "/api/v3/repos/acme/widgets";

  return { request, store, base };
}
