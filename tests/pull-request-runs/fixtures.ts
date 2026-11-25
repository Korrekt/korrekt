import { afterEach, expect } from "bun:test";

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ApiDeps } from "../../src/api/v3/helpers";
import { createApiV3 } from "../../src/api/v3";
import type { EnrouteClient } from "../../src/enroute/api/client";
import { mintToken } from "../../src/enroute/hooks/token";
import { createJsonlStore } from "../../src/store/store";
import type { RepoStore } from "../../src/store/types";

export const NOW = 1_700_000_000;
export const TOKEN_SECRET = "pull-runs-secret";
export const BASE = "1".repeat(40);
export const HEAD = "2".repeat(40);
export const HEAD2 = "3".repeat(40);

/** A pipeline in the shape every CI configuration has: it declares the pull request event. */
export const CI = [
  "on: [pull_request, push]",
  "jobs:",
  "  build:",
  "    steps:",
  "      - run: bun test",
].join("\n");

export const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** One commit in the shape `ListCommits` decodes to; only its id is ever asserted. */
export function commitAt(id: string) {
  return {
    id,
    parentIds: [],
    treeId: "4".repeat(40),
    author: { name: "Octocat", email: "octocat@example.com", timestamp: NOW },
    committer: { name: "Octocat", email: "octocat@example.com", timestamp: NOW },
    summary: `commit ${id.slice(0, 7)}`,
    body: "",
  };
}

export function token(): string {
  return mintToken(
    {
      sub: "user-1",
      login: "octocat",
      groups: ["korrekt:acme:write"],
      exp: NOW + 3600,
      iat: NOW,
      jti: crypto.randomUUID(),
    },
    TOKEN_SECRET,
  );
}

export async function fixture(ci: string = CI) {
  const dir = mkdtempSync(join(tmpdir(), "korrekt-pr-runs-"));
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

  // The head branch moves when a commit is pushed, exactly as Enroute's refs would.
  let headSha = HEAD;
  const enroute = {
    async getRepository(key: string) {
      return {
        key,
        defaultBranch: "refs/heads/main",
        lastPush: NOW,
        objectFormat: "sha1" as const,
      };
    },
    async listRefs() {
      return {
        defaultBranch: "refs/heads/main",
        refs: [
          { name: "refs/heads/main", objectId: BASE },
          { name: "refs/heads/feature", objectId: headSha },
        ],
      };
    },
    async isAncestor(_key: string, ancestor: string) {
      return ancestor === BASE;
    },
    async findMergeBases() {
      return { baseCommitIds: [BASE], exhausted: false };
    },
    // `.korrekt/ci.yml` lives on the commits, so the pipeline a run uses is the one that
    // shipped with the code it tests (D39).
    async listTree(_key: string, id: string) {
      if (id.startsWith("tree:")) {
        return { entries: [{ path: "ci.yml", kind: "blob" as const, objectId: `blob:${id}` }] };
      }
      return { entries: [{ path: ".korrekt", kind: "tree" as const, objectId: `tree:${id}` }] };
    },
    async getObject() {
      return { header: { kind: "blob" as const }, data: new TextEncoder().encode(ci) };
    },
    async diffCommit() {
      return { changes: [], truncated: false };
    },
    // One commit on the branch and then the base: the same walk a count and the
    // `commits` connection read. Without it the fake would answer no history at all, and
    // a rollup reached through `pullRequest.commits` would have nowhere to look.
    async listCommits(_key: string, commitId: string) {
      if (commitId === BASE) return { commits: [commitAt(BASE)], nextPageToken: "" };
      return { commits: [commitAt(commitId), commitAt(BASE)], nextPageToken: "" };
    },
  } as unknown as EnrouteClient;

  const deps: ApiDeps = {
    enroute,
    store,
    registry: {
      keys: () => ["acme/widgets"],
      has: () => true,
      ready: () => true,
      noteDeleted: () => {},
      noteCreated: () => {},
    } as never,
    publicUrl: "http://github.localhost",
    apiBaseUrl: "http://github.localhost/api/v3",
    ghesVersion: "3.13.0",
    tokenSecret: TOKEN_SECRET,
    now: () => NOW,
  };

  const api = createApiV3(deps);
  const request = async (path: string, body?: unknown, method = "POST") =>
    api.request(
      new Request(`http://github.localhost${path}`, {
        method: body === undefined ? "GET" : method,
        headers: {
          authorization: `Bearer ${token()}`,
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
    );

  return {
    api,
    deps,
    store,
    request,
    repo: () => store.repo("acme/widgets"),
    pushHead: (sha: string) => {
      headSha = sha;
    },
  };
}

export function openPull(
  request: (path: string, body?: unknown, method?: string) => Promise<Response>,
) {
  return request("/repos/acme/widgets/pulls", {
    title: "Change the widgets",
    head: "feature",
    base: "main",
  });
}

/** A branch protection rule that requires the job name the pipeline produces (D38). */
export async function requireBuild(repo: RepoStore) {
  await repo.protections.put(
    {
      id: "main",
      version: 1,
      pattern: "refs/heads/main",
      allowDirectPush: false,
      blockForce: true,
      blockDelete: true,
      requiredApprovals: 0,
      dismissStale: false,
      requireUpToDate: false,
      requiredStatusChecks: ["build"],
    },
    0,
  );
}

/**
 * A worker leases the only runnable job over the real protocol and reports a conclusion.
 * Through the route rather than `completeJob`, because the route is what writes the check
 * the merge gate reads (D38).
 */
export async function runJob(
  request: (path: string, body?: unknown, method?: string) => Promise<Response>,
  repo: RepoStore,
  conclusion: "success" | "failure",
) {
  const leased = (await (
    await request("/repos/acme/widgets/runner/lease", { runner: "runner-1" })
  ).json()) as { job: { id: string; name: string; sha: string } };
  const done = await request(`/repos/acme/widgets/runner/jobs/${leased.job.id}/complete`, {
    conclusion,
    exit_code: conclusion === "success" ? 0 : 1,
  });
  expect(done.status).toBe(200);
  expect((await repo.jobs.get(leased.job.id))?.status).toBe(conclusion);
  return leased.job;
}
