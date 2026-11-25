import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../../src/app";
import type { ApiDeps } from "../../src/api/v3/helpers";
import { mintAccessToken } from "../../src/auth/access-token";
import { TOKEN_SCOPES } from "../../src/auth/scopes";
import type { EnrouteClient } from "../../src/enroute/api/client";
import type { EnrouteRepository } from "../../src/enroute/api/repository";
import { loadMigrations, migrate } from "../../src/store/migrate";
import { EXPECTED_SCHEMA_VERSION } from "../../src/store/schema";
import { sqliteDriver, type SqlDriver } from "../../src/store/sql";
import { createSqlStore, type SqlStore } from "../../src/store/sql-store";
import type { RepositoryMeta } from "../../src/store/types";

// Divisible by both windows (3600 and 60), so a reset is exactly one window away.
export const NOW = 1_699_999_200;

export const dirs: string[] = [];
export const closers: Array<() => void> = [];

export function cleanup(): void {
  for (const close of closers.splice(0)) close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
}

export function offline(): EnrouteClient {
  const repository: EnrouteRepository = {
    key: "acme/widgets",
    defaultBranch: "refs/heads/main",
    lastPush: NOW,
    objectFormat: "sha1",
  };
  const refuse = async (): Promise<never> => {
    throw new Error("the fake forge does not answer that");
  };
  return {
    async createRepository() {
      return repository;
    },
    async getRepository(key) {
      if (key !== repository.key) throw new Error(`no repository ${key}`);
      return repository;
    },
    listRepositories: refuse,
    listAllRepositories: refuse,
    deleteRepository: refuse,
    listRefs: refuse,
    updateRefs: refuse,
    isAncestor: refuse,
    getObject: refuse,
    listTree: refuse,
    listCommits: refuse,
    diffCommit: refuse,
    findMergeBases: refuse,
    createCommit: refuse,
    close() {},
  };
}

export interface Harness {
  app: ReturnType<typeof createApp>;
  store: SqlStore;
  driver: SqlDriver;
  clock: { now: number };
  token: string;
}

export async function harness(): Promise<Harness> {
  const dir = mkdtempSync(join(tmpdir(), "korrekt-budget-"));
  dirs.push(dir);
  const driver = sqliteDriver();
  await migrate({
    driver,
    owner: "test",
    now: NOW,
    expectedVersion: EXPECTED_SCHEMA_VERSION,
    migrations: loadMigrations(),
    waitMs: 100,
  });
  const clock = { now: NOW };
  const store = await createSqlStore({
    driver,
    now: () => clock.now,
    expectedVersion: EXPECTED_SCHEMA_VERSION,
    dataDir: dir,
  });
  closers.push(() => store.close());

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

  const deps: ApiDeps = {
    enroute: offline(),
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
    now: () => clock.now,
    tokens: store.tokens,
    usage: store.usage,
  };

  const app = createApp({
    hooksUrl: "http://app:3000/api/enroute/hooks",
    getHookPublicKey: () => undefined,
    now: () => clock.now,
    authorize: { tokenSecret: "test-secret" },
    api: { deps, apiHost: "api.github.localhost", publicUrl: "http://github.localhost" },
  });

  const minted = mintAccessToken({
    name: "budget probe",
    sub: "user-budget",
    login: "octocat",
    groups: ["korrekt:acme:admin"],
    scopes: [...TOKEN_SCOPES],
    now: NOW,
    expiresAt: NOW + 86_400,
  });
  await store.tokens.create(minted.record, minted.hash);

  return { app, store, driver, clock, token: minted.token };
}

export const anonymous = (ip: string) => ({ headers: { "x-forwarded-for": ip } });
export const authorized = (token: string) => ({ headers: { authorization: `Bearer ${token}` } });
