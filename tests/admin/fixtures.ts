import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApiV3 } from "../../src/api/v3";
import type { ApiDeps } from "../../src/api/v3/helpers";
import type { EnrouteClient } from "../../src/enroute/api/client";
import { mintToken } from "../../src/enroute/hooks/token";
import { createJsonlStore } from "../../src/store/store";
import type { RepositoryMeta } from "../../src/store/types";

export const NOW = 1_700_000_000;
export const TOKEN_SECRET = "admin-token-secret";

export const dirs: string[] = [];

export function cleanup(): void {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
}

export function token(groups: string[] = []): string {
  return mintToken(
    {
      sub: "user-1",
      login: "octocat",
      groups,
      exp: NOW + 3600,
      iat: NOW,
      jti: crypto.randomUUID(),
    },
    TOKEN_SECRET,
  );
}

export const ADMIN = ["korrekt:admin"];

export const get = (path: string, groups: string[] = ADMIN) =>
  new Request(`http://api.github.localhost${path}`, {
    headers: { authorization: `Bearer ${token(groups)}` },
  });

export function repository(key: string, createdAt = NOW): RepositoryMeta {
  return {
    id: key,
    key,
    description: "",
    private: false,
    archived: false,
    defaultBranch: "main",
    createdAt,
    updatedAt: createdAt,
    createdBy: { sub: "user-1", login: "octocat" },
    version: 1,
  };
}

/**
 * Two repositories in the store, one of them absent from the registry: the drift the
 * overview is supposed to surface. `widgets` carries the issue, run and job fixtures.
 */
export async function fixture(options: { enrouteFails?: boolean } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "korrekt-admin-"));
  dirs.push(dir);
  const store = createJsonlStore({ dataDir: dir, lock: false });

  await store.repositories.put(repository("acme/widgets"), 0);
  await store.repositories.put(repository("acme/api", NOW - 1000), 0);

  await store.users.put(
    {
      id: "octocat",
      version: 1,
      login: "octocat",
      displayName: "Octo Cat",
      email: "octocat@example.com",
      emails: [
        {
          address: "octo@example.com",
          primary: true,
          verified: true,
          visibility: "public",
          addedAt: NOW,
        },
      ],
      updatedAt: NOW,
    },
    0,
  );

  await store.groups.put(
    {
      id: "acme",
      version: 1,
      key: "acme",
      name: "Acme",
      description: "The acme group",
      membershipSource: "korrekt",
      members: ["octocat", "hubot"],
      admins: ["octocat"],
      createdAt: NOW,
      createdBy: { sub: "user-1", login: "octocat" },
    },
    0,
  );
  // A record written before the switch: absent means the IdP still decides.
  await store.groups.put(
    {
      id: "beta",
      version: 1,
      key: "beta",
      name: "Beta",
      description: "",
      createdAt: NOW,
      createdBy: { sub: "user-1", login: "octocat" },
    },
    0,
  );

  await store.teams.put(
    {
      id: "acme/builders",
      version: 1,
      group: "acme",
      slug: "builders",
      name: "Builders",
      description: "",
      members: ["octocat"],
      maintainers: [],
      createdAt: NOW,
      updatedAt: NOW,
    },
    0,
  );

  await store.sessions.put(
    {
      id: "session-1",
      version: 1,
      login: "octocat",
      createdAt: NOW - 50,
      lastSeenAt: NOW,
    },
    0,
  );

  const widgets = store.repo("acme/widgets");
  await widgets.issues.put(
    {
      id: "issue-1",
      version: 1,
      number: 1,
      title: "Broken",
      body: "",
      state: "open",
      locked: false,
      // `ghost` exists nowhere else: no profile, no repository, only this issue.
      author: { sub: "user-3", login: "ghost" },
      assignees: [],
      labels: [],
      commentCount: 0,
      createdAt: NOW - 500,
      updatedAt: NOW - 500,
    },
    0,
  );

  await widgets.runs.put(
    {
      id: "run-1",
      version: 1,
      repo: "acme/widgets",
      number: 7,
      sha: "a".repeat(40),
      ref: "refs/heads/main",
      event: "push",
      status: "queued",
      createdAt: NOW - 100,
      createdBy: "octocat",
      jobCount: 2,
    },
    0,
  );

  const job = (id: string, status: "queued" | "running", leaseExpiresAt?: number) => ({
    id,
    version: 1,
    repo: "acme/widgets",
    runId: "run-1",
    runNumber: 7,
    name: id,
    sha: "a".repeat(40),
    ref: "refs/heads/main",
    image: "alpine:3.20",
    steps: [{ run: "echo hi" }],
    env: {},
    needs: [],
    timeoutSeconds: 900,
    artifacts: [],
    status,
    attempts: 1,
    ...(leaseExpiresAt !== undefined ? { leaseExpiresAt } : {}),
  });
  await widgets.jobs.put(job("build", "queued"), 0);
  // Holding a lease that already expired: no worker will ever report it back.
  await widgets.jobs.put(job("lint", "running", NOW - 10), 0);

  const enroute = {
    async listRepositories() {
      if (options.enrouteFails) throw new Error("connect ECONNREFUSED enroute:50051");
      return { repositories: [], nextPageToken: "" };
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
    tokenSecret: TOKEN_SECRET,
    now: () => NOW,
  };

  return { api: createApiV3(deps), store, dir };
}
