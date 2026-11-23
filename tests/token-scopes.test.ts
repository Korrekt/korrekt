import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createApp } from "../src/app";
import type { ApiDeps } from "../src/api/v3/helpers";
import { mintAccessToken } from "../src/auth/access-token";
import { createSessionService } from "../src/auth/session";
import { LEGACY_TOKEN_SCOPES, TOKEN_SCOPES } from "../src/auth/scopes";
import type { EnrouteClient } from "../src/enroute/api/client";
import type { EnrouteRepository } from "../src/enroute/api/repository";
import { loadMigrations, migrate } from "../src/store/migrate";
import { EXPECTED_SCHEMA_VERSION } from "../src/store/schema";
import { sqliteDriver } from "../src/store/sql";
import { createSqlStore, type SqlStore } from "../src/store/sql-store";
import type { RepositoryMeta } from "../src/store/types";

const NOW = 1_700_000_000;

const dirs: string[] = [];
const closers: Array<() => void> = [];

afterEach(() => {
  for (const close of closers.splice(0)) close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function fakeEnroute(deleted: string[] = []): EnrouteClient {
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
    async deleteRepository(key) {
      deleted.push(key);
    },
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

interface Harness {
  app: ReturnType<typeof createApp>;
  store: SqlStore;
  request: (path: string, init?: RequestInit) => Promise<Response>;
  token: string;
  sessionCookie: string;
  scopes: string[];
}

let principals = 0;

async function harness(scopes: string[] = [...TOKEN_SCOPES]): Promise<Harness> {
  const dir = mkdtempSync(join(tmpdir(), "korrekt-scopes-"));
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
  const store = await createSqlStore({
    driver,
    now: () => NOW,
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

  const login = `probe-${principals}`;
  const sub = `user-probe-${principals}`;
  principals += 1;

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
    tokens: store.tokens,
    usage: store.usage,
  };
  const session = createSessionService({
    secret: "session-secret",
    publicUrl: "http://github.localhost",
    isRevoked: (jti) => store.revocations.has(jti),
  });
  deps.session = session;

  const app = createApp({
    hooksUrl: "http://app:3000/api/enroute/hooks",
    getHookPublicKey: () => undefined,
    now: () => NOW,
    authorize: { tokenSecret: "test-secret" },
    api: { deps, apiHost: "api.github.localhost", publicUrl: "http://github.localhost" },
  });

  const minted = mintAccessToken({
    name: "scope probe",
    sub,
    login,
    // The account is an administrator, so the account's own access never causes a test's
    // denial: only the token's scope can.
    groups: ["korrekt:acme:admin"],
    scopes,
    now: NOW,
    expiresAt: NOW + 3600,
  });
  await store.tokens.create(minted.record, minted.hash);

  const sessionToken = await session.issue(
    {
      sub,
      login,
      groups: ["korrekt:acme:admin"],
    },
    NOW,
  );
  if (!sessionToken) throw new Error("the session service did not issue a cookie");

  const request = async (path: string, init: RequestInit = {}) =>
    app.request(path, {
      ...init,
      headers: {
        authorization: `Bearer ${minted.token}`,
        ...(init.headers as Record<string, string> | undefined),
      },
    });

  return {
    app,
    store,
    request,
    token: minted.token,
    sessionCookie: `korrekt_session=${sessionToken}`,
    scopes,
  };
}

interface Probe {
  scope: string;
  name: string;
  path: string;
  method?: string;
  body?: string;
  allowedStatus: number;
}

const PROBES: Probe[] = [
  {
    scope: "repo",
    name: "a repository read",
    path: "/api/v3/repos/acme/widgets",
    allowedStatus: 200,
  },
  {
    scope: "read:org",
    name: "the caller's organisations",
    path: "/api/v3/user/orgs",
    allowedStatus: 200,
  },
  {
    scope: "admin:repo_hook",
    name: "the repository's hooks",
    path: "/api/v3/repos/acme/widgets/hooks",
    allowedStatus: 200,
  },
  {
    scope: "workflow",
    name: "a workflow dispatch",
    path: "/api/v3/repos/acme/widgets/actions/workflows/999/dispatches",
    method: "POST",
    body: "{}",
    allowedStatus: 404,
  },
  {
    scope: "delete_repo",
    name: "deleting the repository",
    path: "/api/v3/repos/acme/widgets",
    method: "DELETE",
    allowedStatus: 204,
  },
  {
    scope: "user",
    name: "editing the caller's profile",
    path: "/api/v3/user",
    method: "PATCH",
    body: "{}",
    allowedStatus: 200,
  },
];

describe("personal access token scopes (0069)", () => {
  for (const scope of TOKEN_SCOPES) {
    test(`a token with only ${scope} allows its own route and no other`, async () => {
      for (const probe of PROBES) {
        const { request } = await harness([scope]);
        const response = await request(probe.path, {
          method: probe.method ?? "GET",
          ...(probe.body
            ? { headers: { "content-type": "application/json" }, body: probe.body }
            : {}),
        });

        if (probe.scope === scope) {
          expect(response.status).toBe(probe.allowedStatus);
          expect(response.headers.get("x-oauth-scopes")).toBe(scope);
          expect(response.headers.get("x-accepted-oauth-scopes")).toBe(probe.scope);
          continue;
        }

        expect(response.status).toBe(403);
        expect(response.headers.get("x-oauth-scopes")).toBe(scope);
        expect(response.headers.get("x-accepted-oauth-scopes")).toBe(probe.scope);
        const body = (await response.json()) as { message?: string };
        expect(body.message).toBe("Resource not accessible by personal access token");
        // A scope refusal is a real request: it still says how much budget is left.
        expect(response.headers.get("x-ratelimit-limit")).toBe("5000");
        expect(response.headers.get("x-ratelimit-resource")).toBe("core");
      }
    });
  }

  test("a session is the account and is not limited by a token's scopes", async () => {
    const { app, sessionCookie } = await harness(["user"]);
    // `repo` would be required of a token, and this session does not carry a token at all.
    const response = await app.request("/api/v3/repos/acme/widgets", {
      headers: { cookie: sessionCookie },
    });
    expect(response.status).toBe(200);
    // GitHub does not describe a session with an OAuth scope header, and neither do we.
    expect(response.headers.get("x-oauth-scopes")).toBeNull();
    expect(response.headers.get("x-accepted-oauth-scopes")).toBe("repo");
  });

  test("a token's scope list is reported exactly, not the ceiling", async () => {
    const { request } = await harness(["read:org"]);
    const response = await request("/api/v3/user/orgs");
    expect(response.status).toBe(200);
    expect(response.headers.get("x-oauth-scopes")).toBe("read:org");
  });

  test("a pre-0069 token is treated as carrying the full vocabulary", async () => {
    const { app, store } = await harness([...TOKEN_SCOPES]);
    const legacy = mintAccessToken({
      name: "pre-0069",
      sub: "user-legacy",
      login: "legacy",
      groups: ["korrekt:acme:admin"],
      scopes: [...LEGACY_TOKEN_SCOPES],
      now: NOW,
      expiresAt: NOW + 3600,
    });
    await store.tokens.create(legacy.record, legacy.hash);
    const call = (path: string, init: RequestInit = {}) =>
      app.request(path, {
        ...init,
        headers: {
          authorization: `Bearer ${legacy.token}`,
          ...(init.headers as Record<string, string> | undefined),
        },
      });

    const user = await call("/api/v3/user");
    expect(user.status).toBe(200);
    // The header reports the effective set. Showing the four stored names would
    // under-report what the token can do, and `gh auth status` reads this header.
    expect(user.headers.get("x-oauth-scopes")).toBe(TOKEN_SCOPES.join(", "));

    const hooks = await call("/api/v3/repos/acme/widgets/hooks");
    expect(hooks.status).toBe(200);
    expect(hooks.headers.get("x-oauth-scopes")).toBe(TOKEN_SCOPES.join(", "));

    const dispatch = await call("/api/v3/repos/acme/widgets/actions/workflows/999/dispatches", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    // Past the scope gate: the fake workflow id is the handler's 404, not a 403.
    expect(dispatch.status).toBe(404);
  });

  test("an empty scope list is a pre-0069 row and keeps the full vocabulary", async () => {
    const { app, store } = await harness([...TOKEN_SCOPES]);
    const empty = mintAccessToken({
      name: "empty",
      sub: "user-empty",
      login: "empty",
      groups: ["korrekt:acme:admin"],
      scopes: [],
      now: NOW,
      expiresAt: NOW + 3600,
    });
    await store.tokens.create(empty.record, empty.hash);
    const response = await app.request("/api/v3/user", {
      headers: { authorization: `Bearer ${empty.token}` },
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("x-oauth-scopes")).toBe(TOKEN_SCOPES.join(", "));
  });

  test("a token narrowed to repo after 0069 stays narrow", async () => {
    const { app, store } = await harness([...TOKEN_SCOPES]);
    const narrow = mintAccessToken({
      name: "narrow",
      sub: "user-narrow",
      login: "narrow",
      groups: ["korrekt:acme:admin"],
      scopes: ["repo"],
      now: NOW,
      expiresAt: NOW + 3600,
    });
    await store.tokens.create(narrow.record, narrow.hash);
    const call = (path: string, init: RequestInit = {}) =>
      app.request(path, {
        ...init,
        headers: {
          authorization: `Bearer ${narrow.token}`,
          ...(init.headers as Record<string, string> | undefined),
        },
      });

    for (const path of [
      "/api/v3/user",
      "/api/v3/repos/acme/widgets/hooks",
      "/api/v3/repos/acme/widgets/actions/workflows/999/dispatches",
    ]) {
      const response = await call(
        path,
        path.endsWith("dispatches")
          ? { method: "POST", body: "{}", headers: { "content-type": "application/json" } }
          : {},
      );
      expect(response.status).toBe(403);
      expect(response.headers.get("x-oauth-scopes")).toBe("repo");
    }
  });
});
