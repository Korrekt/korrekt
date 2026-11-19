import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createApp } from "../src/app";
import type { ApiDeps } from "../src/api/v3/helpers";
import type { EnrouteClient } from "../src/enroute/api/client";
import { EnrouteError } from "../src/enroute/grpc/status";
import type { EnrouteRepository } from "../src/enroute/api/repository";
import { mintToken } from "../src/enroute/hooks/token";
import { createJsonlStore } from "../src/store/store";
import { createSessionService } from "../src/auth/session";
import type { RepositoryMeta } from "../src/store/types";

const NOW = 1_700_000_000;
const README = "c".repeat(40);
const TREE = "b".repeat(40);
const COMMIT = "a".repeat(40);
const SUBTREE = "d".repeat(40);
const INDEX = "e".repeat(40);

const dirs: string[] = [];

async function json<T = any>(response: Response): Promise<T> {
  return (await response.json()) as T;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function fakeEnroute(): EnrouteClient {
  const repositories = new Map<string, EnrouteRepository>();
  repositories.set("acme/widgets", {
    key: "acme/widgets",
    defaultBranch: "refs/heads/main",
    lastPush: NOW,
    objectFormat: "sha1",
  });

  const blobs = new Map<string, Uint8Array>([
    [README, new TextEncoder().encode("# widgets\n")],
    [INDEX, new TextEncoder().encode("export {};\n")],
  ]);

  const commit = {
    id: COMMIT,
    parentIds: [],
    treeId: TREE,
    author: { name: "Octo Cat", email: "octocat@example.com", timestamp: NOW },
    committer: { name: "Octo Cat", email: "octocat@example.com", timestamp: NOW },
    summary: "Initial commit",
    body: "",
  };

  return {
    async createRepository(input) {
      const repo = {
        key: input.key,
        defaultBranch: input.defaultBranch ?? "refs/heads/main",
        lastPush: NOW,
        objectFormat: "sha1" as const,
      };
      repositories.set(input.key, repo);
      return repo;
    },
    async getRepository(key) {
      const repo = repositories.get(key);
      if (!repo) throw new EnrouteError(5, "no such repository");
      return repo;
    },
    async listRepositories() {
      return { repositories: [...repositories.values()], nextPageToken: "" };
    },
    async listAllRepositories() {
      return [...repositories.values()];
    },
    async deleteRepository(key) {
      repositories.delete(key);
    },
    async listRefs() {
      return {
        refs: [{ name: "refs/heads/main", objectId: COMMIT }],
        defaultBranch: "refs/heads/main",
      };
    },
    async updateRefs(_key, updates) {
      return updates.map((update) => ({ refname: update.refname }));
    },
    async isAncestor(_key, ancestor, descendant) {
      return ancestor === descendant;
    },
    async getObject(_key, objectId) {
      const data = blobs.get(objectId);
      if (!data) throw new EnrouteError(5, "no such object");
      return { header: { kind: "blob" as const, size: data.length }, data };
    },
    async listTree() {
      return {
        entries: [
          { path: "README.md", kind: "blob" as const, objectId: README },
          { path: "src", kind: "tree" as const, objectId: SUBTREE },
          { path: "src/index.ts", kind: "blob" as const, objectId: INDEX },
        ],
        truncated: false,
      };
    },
    async listCommits() {
      return { commits: [commit], nextPageToken: "" };
    },
    async diffCommit() {
      return {
        changes: [{ path: "README.md", newObjectId: README }],
        truncated: false,
      };
    },
    async findMergeBases() {
      return { baseCommitIds: [COMMIT], exhausted: false };
    },
    async createCommit() {
      return { commitId: COMMIT, treeId: TREE };
    },
    close() {},
  };
}

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "korrekt-api-"));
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
  store.repositories.put(meta, 0);

  const enroute = fakeEnroute();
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

  const session = createSessionService({
    secret: "session-secret",
    publicUrl: "http://github.localhost",
  });
  deps.session = session;

  const app = createApp({
    hooksUrl: "http://app:3000/api/enroute/hooks",
    getHookPublicKey: () => undefined,
    now: () => NOW,
    authorize: { tokenSecret: "test-secret" },
    api: { deps, apiHost: "api.github.localhost", publicUrl: "http://github.localhost" },
    web: {
      deps,
      session,
      devLogin: true,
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

  return { app, request, store, deps, token, session };
}

describe("REST tier 1", () => {
  test("rejects a request with no token", async () => {
    const { app } = fixture();
    const response = await app.request("/api/v3/user");
    expect(response.status).toBe(401);
    expect(response.headers.get("x-oauth-scopes")).toContain("repo");
  });

  test("serves the viewer, meta and rate limit", async () => {
    const { request } = fixture();

    const user = await request("/api/v3/user");
    expect(user.status).toBe(200);
    expect((await json(user)).login).toBe("octocat");

    const meta = await request("/api/v3/meta");
    expect((await json(meta)).installed_version).toBe("3.13.0");

    const rate = await request("/api/v3/rate_limit");
    expect((await json(rate)).resources.core.limit).toBe(5000);
  });

  test("serves a repository and its contents, with an ETag", async () => {
    const { request } = fixture();

    const repo = await request("/api/v3/repos/acme/widgets");
    expect(repo.status).toBe(200);
    const body = await json(repo);
    expect(body.full_name).toBe("acme/widgets");
    expect(body.default_branch).toBe("main");
    expect(body.permissions.push).toBe(true);

    const contents = await request("/api/v3/repos/acme/widgets/contents/README.md");
    expect(contents.status).toBe(200);
    const file = await json(contents);
    expect(file.type).toBe("file");
    expect(Uint8Array.fromBase64(file.content)).toEqual(
      new TextEncoder().encode("# widgets\n"),
    );

    const tag = contents.headers.get("etag");
    expect(tag).toBeTruthy();
    const cached = await request("/api/v3/repos/acme/widgets/contents/README.md", {
      headers: { "if-none-match": tag ?? "" },
    });
    expect(cached.status).toBe(304);
  });

  test("serves branches, refs, trees, commits and compare", async () => {
    const { request } = fixture();

    const branches = await request("/api/v3/repos/acme/widgets/branches");
    expect((await json(branches))[0].name).toBe("main");

    const ref = await request("/api/v3/repos/acme/widgets/git/refs/heads/main");
    expect((await json(ref)).ref).toBe("refs/heads/main");

    const tree = await request(
      "/api/v3/repos/acme/widgets/git/trees/main?recursive=1",
    );
    expect((await json(tree)).tree.map((entry: { path: string }) => entry.path)).toEqual([
      "README.md",
      "src",
      "src/index.ts",
    ]);

    const commits = await request("/api/v3/repos/acme/widgets/commits");
    expect((await json(commits))[0].sha).toBe(COMMIT);

    const compare = await request("/api/v3/repos/acme/widgets/compare/main...main");
    expect((await json(compare)).status).toBe("identical");
  });

  test("lists only repositories the caller may read", async () => {
    const { request } = fixture();
    const list = await request("/api/v3/user/repos");
    expect(list.status).toBe(200);
    // acme/widgets is public, so it is visible to any authenticated caller.
    expect((await json(list))[0].full_name).toBe("acme/widgets");
  });

  test("answers 404 for a repository Enroute does not know", async () => {
    const { request } = fixture();
    const response = await request("/api/v3/repos/acme/missing");
    expect(response.status).toBe(404);
  });
});

describe("GraphQL", () => {
  test("answers the viewer query gh uses for auth status", async () => {
    const { request } = fixture();
    const response = await request("/graphql", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ query: "query UserCurrent{viewer{login}}" }),
    });

    expect(response.status).toBe(200);
    expect(await json(response)).toEqual({ data: { viewer: { login: "octocat" } } });
  });

  test("answers repository and repositoryOwner, which gh repo list/view use", async () => {
    const { request } = fixture();

    const view = await request("/graphql", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        query:
          "query RepositoryInfo($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { name owner { login } description } }",
        variables: { owner: "acme", name: "widgets" },
      }),
    });
    expect(await json(view)).toEqual({
      data: { repository: { name: "widgets", owner: { login: "acme" }, description: "Widgets" } },
    });

    const list = await request("/graphql", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        query:
          "query RepositoryList { repositoryOwner(login: \"acme\") { login repositories(first: 30) { nodes { nameWithOwner isPrivate } totalCount pageInfo { hasNextPage endCursor } } } }",
      }),
    });
    expect(await json(list)).toEqual({
      data: {
        repositoryOwner: {
          login: "acme",
          repositories: {
            nodes: [{ nameWithOwner: "acme/widgets", isPrivate: false }],
            totalCount: 1,
            pageInfo: { hasNextPage: false, endCursor: expect.any(String) },
          },
        },
      },
    });
  });
});


describe("sessions", () => {
  test("round-trips, refuses a tampered token, and expires", async () => {
    const { session } = fixture();
    const token = await session.issue(
      { sub: "user-1", login: "octocat", groups: ["korrekt:acme:read"] },
      NOW,
    );

    expect(token).toBeTruthy();
    const claims = await session.verify(token ?? "", NOW);
    expect(claims?.login).toBe("octocat");
    expect(claims?.groups).toEqual(["korrekt:acme:read"]);

    expect(await session.verify(`${token}x`, NOW)).toBeUndefined();
    expect(await session.verify(token ?? "", NOW + 9 * 60 * 60)).toBeUndefined();
  });
});

describe("web UI", () => {
  test("renders the signed-out home, signs in, and browses a repository", async () => {
    const { app, session } = fixture();

    const signedOut = await app.request("/");
    expect(signedOut.status).toBe(200);
    expect(await signedOut.text()).toContain("Sign in");

    const login = await app.request("/login", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        login: "octocat",
        sub: "user-1",
        groups: "korrekt:acme:write",
      }).toString(),
      redirect: "manual",
    });
    expect(login.status).toBe(303);
    const cookie = (login.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
    expect(cookie).toContain("korrekt_session=");

    const home = await app.request("/", { headers: { cookie } });
    expect(await home.text()).toContain("acme/widgets");

    const repo = await app.request("/acme/widgets", { headers: { cookie } });
    expect(await repo.text()).toContain("README.md");

    const cookieFromSession = session.cookie(
      (await session.issue({ sub: "user-1", login: "octocat", groups: [] }, NOW)) ?? "",
    );
    expect(cookieFromSession).toContain("HttpOnly");
  });

  test("does not sign in with a tampered session cookie", async () => {
    const { app } = fixture();
    const cookie = "korrekt_session=v1.eyJhbGciOiJkaXIiLCJlbmMiOiJBMjU2R0NNIn0.x.y.z";
    const home = await app.request("/", { headers: { cookie } });
    expect(await home.text()).toContain("Sign in");
  });
});
