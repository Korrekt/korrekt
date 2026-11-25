import { expect } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { createApp } from "../../src/app";
import { signIn } from "../sign-in";
import type { ApiDeps } from "../../src/api/v3/helpers";
import type { EnrouteClient } from "../../src/enroute/api/client";
import { EnrouteError } from "../../src/enroute/grpc/status";
import { mintToken } from "../../src/enroute/hooks/token";
import { createJsonlStore } from "../../src/store/store";
import { createSessionService } from "../../src/auth/session";
import {
  matchesSearchQuery,
  parseSearchQuery,
  queryValues,
  resolveLogin,
  type SearchSubject,
} from "../../src/lib/search-query";

export const NOW = 1_700_000_000;
export const REPO = "acme/widgets";
// .scratch/ is gitignored; tests must not leave state in the world outside the repo.
export const SCRATCH = join(import.meta.dir, "..", ".scratch");

export const dirs: string[] = [];

export function cleanup(): void {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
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
  } as unknown as EnrouteClient;
}

export function fixture() {
  mkdirSync(SCRATCH, { recursive: true });
  const dir = mkdtempSync(join(SCRATCH, "search-query-"));
  dirs.push(dir);

  const store = createJsonlStore({ dataDir: dir, lock: false });
  store.repositories.put(
    {
      id: REPO,
      key: REPO,
      description: "Widgets, bolts and nuts",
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

  const repo = store.repo(REPO);
  repo.milestones.put(
    {
      id: "1",
      version: 1,
      number: 1,
      title: "v1",
      description: "",
      state: "open",
      createdAt: NOW,
      updatedAt: NOW,
    },
    0,
  );
  repo.issues.put(
    {
      id: "1",
      version: 1,
      number: 1,
      title: "Assigned bug",
      body: "The diff is broken",
      state: "open",
      locked: false,
      author: { sub: "user-2", login: "hubot" },
      assignees: ["octocat"],
      labels: ["bug"],
      milestone: 1,
      commentCount: 1,
      createdAt: NOW,
      updatedAt: NOW + 10,
    },
    0,
  );
  repo.issues.put(
    {
      id: "2",
      version: 1,
      number: 2,
      title: "Unassigned chore",
      body: "Routine cleanup",
      state: "open",
      locked: false,
      author: { sub: "user-1", login: "octocat" },
      assignees: [],
      labels: ["chore"],
      commentCount: 0,
      createdAt: NOW,
      updatedAt: NOW + 5,
    },
    0,
  );
  repo.comments.put(
    {
      id: "1",
      version: 1,
      subjectType: "issue",
      subjectNumber: 1,
      author: { sub: "user-2", login: "hubot" },
      body: "@octocat can you look?",
      createdAt: NOW,
      updatedAt: NOW,
    },
    0,
  );
  repo.pulls.put(
    {
      id: "3",
      version: 1,
      number: 3,
      title: "Change the diff",
      body: "Rendered output",
      state: "open",
      draft: false,
      author: { sub: "user-1", login: "octocat" },
      headRef: "feature",
      headSha: "a".repeat(40),
      baseRef: "main",
      baseSha: "b".repeat(40),
      requestedReviewers: ["hubot"],
      createdAt: NOW,
      updatedAt: NOW + 20,
    },
    0,
  );

  const deps: ApiDeps = {
    enroute: fakeEnroute(),
    store,
    registry: {
      ready: () => true,
      has: (key: string) => key === REPO,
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

  const request = (path: string) =>
    app.request(path, { headers: { authorization: `Bearer ${token}` } });

  const search = async (type: "issues" | "repositories", q: string) => {
    const response = await request(`/api/v3/search/${type}?q=${encodeURIComponent(q)}&per_page=50`);
    expect(response.status).toBe(200);
    return (await response.json()) as {
      total_count: number;
      items: Array<{ number?: number; full_name?: string }>;
    };
  };

  return { app, request, store, search, session };
}
