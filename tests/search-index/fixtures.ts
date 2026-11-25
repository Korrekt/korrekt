import { expect } from "bun:test";
import { createApiV3 } from "../../src/api/v3";
import type { ApiDeps } from "../../src/api/v3/helpers";
import type { EnrouteClient } from "../../src/enroute/api/client";
import { EnrouteError } from "../../src/enroute/grpc/status";
import { mintToken } from "../../src/enroute/hooks/token";
import { loadMigrations, migrate } from "../../src/store/migrate";
import { EXPECTED_SCHEMA_VERSION } from "../../src/store/schema";
import { sqliteDriver } from "../../src/store/sql";
import { createSqlStore, type SqlStore } from "../../src/store/sql-store";
import { rebuildSearchIndex } from "../../src/store/search-index";
import type { RepositoryMeta } from "../../src/store/types";

export const NOW = 1_700_000_000;
export const REPO = "acme/widgets";

export const closers: Array<() => void> = [];

export function cleanup(): void {
  for (const close of closers.splice(0)) close();
}

export function meta(): RepositoryMeta {
  return {
    id: REPO,
    key: REPO,
    description: "Widgets",
    private: false,
    archived: false,
    defaultBranch: "main",
    createdAt: NOW,
    updatedAt: NOW,
    createdBy: { sub: "user-1", login: "octocat" },
    version: 1,
  };
}

export function fakeEnroute(): EnrouteClient {
  return {
    async getRepository(key: string) {
      if (key !== REPO) throw new EnrouteError(5, "no such repository");
      return {
        key,
        defaultBranch: "refs/heads/main",
        lastPush: NOW,
        objectFormat: "sha1" as const,
      };
    },
    async listRefs() {
      return {
        refs: [{ name: "refs/heads/main", objectId: "a".repeat(40) }],
        defaultBranch: "refs/heads/main",
      };
    },
  } as unknown as EnrouteClient;
}

export interface Harness {
  store: SqlStore;
  driver: ReturnType<typeof sqliteDriver>;
  request: (path: string, init?: RequestInit) => Promise<Response>;
  search: (q: string) => Promise<{ total_count: number; items: Array<{ number: number }> }>;
}

export async function harness(): Promise<Harness> {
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
  await store.repositories.put(meta(), 0);

  const deps: ApiDeps = {
    enroute: fakeEnroute(),
    store,
    registry: {
      ready: () => true,
      has: (key) => key === REPO,
      keys: () => [REPO],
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
  const api = createApiV3(deps);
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

  const request = async (path: string, init: RequestInit = {}): Promise<Response> =>
    api.request(`http://github.localhost${path}`, {
      ...init,
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        ...(init.headers as Record<string, string> | undefined),
      },
    });

  const search = async (q: string) => {
    const response = await request(`/search/issues?q=${encodeURIComponent(q)}&per_page=50`);
    expect(response.status).toBe(200);
    return (await response.json()) as { total_count: number; items: Array<{ number: number }> };
  };

  return { store, driver, request, search };
}

export async function createIssue(
  request: Harness["request"],
  fields: { title: string; body: string },
): Promise<number> {
  const response = await request(`/repos/${REPO}/issues`, {
    method: "POST",
    body: JSON.stringify(fields),
  });
  expect(response.status).toBe(201);
  return ((await response.json()) as { number: number }).number;
}
