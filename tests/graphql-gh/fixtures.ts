import { afterEach, expect } from "bun:test";

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { graphql } from "graphql";
import { type ApiDeps } from "../../src/api/v3/helpers";
import type { EnrouteClient } from "../../src/enroute/api/client";
import { createApp } from "../../src/app";
import { createSessionService } from "../../src/auth/session";
import { createGraphQLSchema } from "../../src/api/graphql/schema";
import { mintToken } from "../../src/enroute/hooks/token";
import { createJsonlStore } from "../../src/store/store";

export const NOW = 1_700_000_000;
export const BASE = "1".repeat(40);
export const HEAD = "2".repeat(40);
export const MID = "4".repeat(40);
export const TREE = "3".repeat(40);
export const dirs: string[] = [];

/** What `ListCommits` hands back for one commit, in the shape Enroute decodes it to. */
export function commitOf(
  id: string,
  summary: string,
  options: { body?: string; parents?: string[]; tree?: string } = {},
) {
  return {
    id,
    parentIds: options.parents ?? [],
    treeId: options.tree ?? TREE,
    author: { name: "Octocat", email: "octocat@example.com", timestamp: NOW },
    committer: { name: "Octocat", email: "octocat@example.com", timestamp: NOW },
    summary,
    body: options.body ?? "",
  };
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

export async function fixture(options: { ancestor?: boolean } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "korrekt-graphql-gh-"));
  dirs.push(dir);
  const store = createJsonlStore({ dataDir: dir, lock: false });
  await store.repositories.put(
    {
      id: "acme/widgets",
      key: "acme/widgets",
      description: "",
      private: false,
      archived: false,
      defaultBranch: "main",
      createdAt: NOW,
      updatedAt: NOW,
      createdBy: { sub: "user-1", login: "octocat" },
      version: 1,
    },
    0,
  );
  await store.repo("acme/widgets").pulls.put(
    {
      id: "7",
      version: 1,
      number: 7,
      title: "Change",
      body: "",
      state: "open",
      draft: false,
      author: { sub: "user-2", login: "hubot" },
      headRef: "feature",
      headSha: HEAD,
      baseRef: "main",
      baseSha: BASE,
      createdAt: NOW,
      updatedAt: NOW,
    },
    0,
  );
  await store.repo("acme/widgets").reviews.put(
    {
      id: "review-1",
      version: 1,
      pullNumber: 7,
      author: { sub: "user-1", login: "octocat" },
      state: "approved",
      body: "ok",
      commitId: HEAD,
      submittedAt: NOW,
    },
    0,
  );
  await store.repo("acme/widgets").protections.put(
    {
      id: "refs/heads/main",
      version: 1,
      pattern: "refs/heads/main",
      allowDirectPush: false,
      blockForce: true,
      blockDelete: true,
      requiredApprovals: 1,
      dismissStale: true,
      requireUpToDate: true,
    },
    0,
  );

  // Counted so a test can prove a list row never pays for a single pull's reads.
  const calls = { isAncestor: 0 };
  const createdKeys: string[] = [];
  const enroute = {
    async getRepository(key: string) {
      return {
        key,
        defaultBranch: "refs/heads/main",
        lastPush: NOW,
        objectFormat: "sha1" as const,
      };
    },
    async createRepository(input: { key: string; defaultBranch?: string }) {
      createdKeys.push(input.key);
      return {
        key: input.key,
        defaultBranch: input.defaultBranch ?? "refs/heads/main",
        objectFormat: "sha1" as const,
      };
    },
    async listRefs() {
      return {
        refs: [
          { name: "refs/heads/main", objectId: BASE },
          { name: "refs/heads/feature", objectId: HEAD },
        ],
        defaultBranch: "refs/heads/main",
      };
    },
    async isAncestor() {
      calls.isAncestor++;
      return options.ancestor ?? true;
    },
    // One commit per read, which is what a tip with no history behind it looks like from
    // here. A test that needs a walk or a diff replaces these.
    async listCommits(_key: string, commitId: string) {
      return { commits: [commitOf(commitId, `commit ${commitId.slice(0, 7)}`)], nextPageToken: "" };
    },
    async findMergeBases() {
      return { baseCommitIds: [BASE], exhausted: false };
    },
    async diffCommit() {
      return { changes: [], truncated: false };
    },
  } as unknown as EnrouteClient;

  const deps: ApiDeps = {
    enroute,
    store,
    registry: {
      ready: () => true,
      has: (key: string) => key === "acme/widgets",
      keys: () => ["acme/widgets"],
      refresh: async () => {},
      start: () => {},
      stop: () => {},
      noteCreated: () => {},
      noteDeleted: () => {},
      lastError: () => undefined,
    } as never,
    publicUrl: "http://github.localhost",
    apiBaseUrl: "http://github.localhost/api/v3",
    ghesVersion: "3.13.0",
    tokenSecret: "secret",
    now: () => NOW,
  };
  const claims = {
    sub: "user-1",
    login: "octocat",
    groups: ["korrekt:acme:write"],
    exp: NOW + 1000,
    iat: NOW,
  };

  // The REST half of the same store: a qualifier or an ordering that answers differently
  // over GraphQL is the bug this file is here to catch, so the two are compared in place.
  const session = createSessionService({
    secret: "secret",
    publicUrl: "http://github.localhost",
    isRevoked: () => false,
  });
  deps.session = session;
  const app = createApp({
    hooksUrl: "http://app:3000/api/enroute/hooks",
    getHookPublicKey: () => undefined,
    now: () => NOW,
    authorize: { tokenSecret: "secret" },
    api: { deps, apiHost: "api.github.localhost", publicUrl: "http://github.localhost" },
    web: {
      deps,
      session,
      sessionSecret: "secret",
      tokenSecret: "secret",
      publicUrl: "http://github.localhost",
      now: () => NOW,
    },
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
    "secret",
  );
  const restSearch = async (query: string) => {
    const response = await app.request(
      `/api/v3/search/issues?q=${encodeURIComponent(query)}&per_page=50`,
      { headers: { authorization: `Bearer ${token}` } },
    );
    expect(response.status).toBe(200);
    return (await response.json()) as { total_count: number; items: Array<{ number: number }> };
  };

  return {
    schema: createGraphQLSchema(),
    deps,
    claims,
    restSearch,
    calls,
    createdKeys,
    app,
    token,
  };
}

export async function run(
  source: string,
  context: Awaited<ReturnType<typeof fixture>>,
  claims: Record<string, unknown> = context.claims,
  variables?: Record<string, unknown>,
): Promise<Record<string, any>> {
  const result = await graphql({
    schema: context.schema,
    source,
    ...(variables ? { variableValues: variables } : {}),
    contextValue: { deps: context.deps, claims },
  });
  if (result.errors?.length)
    throw new Error(result.errors.map((error) => error.message).join("; "));
  return result.data as Record<string, any>;
}
