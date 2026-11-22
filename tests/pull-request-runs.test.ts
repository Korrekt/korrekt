import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { graphql } from "graphql";

import { createGraphQLSchema } from "../src/api/graphql/schema";
import type { ApiDeps } from "../src/api/v3/helpers";
import { createApiV3 } from "../src/api/v3";
import { parsePipeline } from "../src/ci/config";
import { completeJob, leaseJob } from "../src/ci/queue";
import { createPushTrigger } from "../src/ci/trigger";
import type { EnrouteClient } from "../src/enroute/api/client";
import { mintToken } from "../src/enroute/hooks/token";
import { createJsonlStore } from "../src/store/store";
import type { RepoStore } from "../src/store/types";

const NOW = 1_700_000_000;
const TOKEN_SECRET = "pull-runs-secret";
const BASE = "1".repeat(40);
const HEAD = "2".repeat(40);
const HEAD2 = "3".repeat(40);

/** A pipeline in the shape every CI configuration has: it declares the pull request event. */
const CI = [
  "on: [pull_request, push]",
  "jobs:",
  "  build:",
  "    steps:",
  "      - run: bun test",
].join("\n");

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** One commit in the shape `ListCommits` decodes to; only its id is ever asserted. */
function commitAt(id: string) {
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

function token(): string {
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

async function fixture(ci: string = CI) {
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

function openPull(request: (path: string, body?: unknown, method?: string) => Promise<Response>) {
  return request("/repos/acme/widgets/pulls", {
    title: "Change the widgets",
    head: "feature",
    base: "main",
  });
}

/** A branch protection rule that requires the job name the pipeline produces (D38). */
async function requireBuild(repo: RepoStore) {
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
async function runJob(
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

describe("the pipeline format", () => {
  test("accepts on: [pull_request], and says which commit a run builds", () => {
    const parsed = parsePipeline(
      ["on: [pull_request]", "jobs:", "  build:", "    steps:", "      - run: bun test"].join("\n"),
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.pipeline.events).toEqual(["pull_request"]);
    // The declaration is not a hint: a pull request run builds the proposed head, never the
    // base tip. Anything else puts the check on a commit the merge gate never reads.
    expect(parsed.pipeline.builds).toEqual({ pull_request: "head" });
  });

  test("accepts a list naming both events, once each", () => {
    const parsed = parsePipeline(
      [
        "on: [push, pull_request, push]",
        "jobs:",
        "  build:",
        "    steps:",
        "      - run: bun test",
      ].join("\n"),
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.pipeline.events).toEqual(["push", "pull_request"]);
    expect(parsed.pipeline.builds).toEqual({ push: "pushed-commit", pull_request: "head" });
  });

  test("refuses an unknown event in a list by name, as it does in a mapping", () => {
    for (const on of ["on: [pull_requests]", "on: pull_requests", "on: { pull_requests: {} }"]) {
      const parsed = parsePipeline(
        [on, "jobs:", "  build:", "    steps:", "      - run: bun test"].join("\n"),
      );
      expect(parsed.ok).toBe(false);
      if (parsed.ok) continue;
      expect(parsed.errors.join(" ")).toContain("“pull_requests”");
      expect(parsed.errors.join(" ")).toContain("expected push, pull_request or workflow_dispatch");
    }
  });
});

describe("pull request runs", () => {
  test("opening a pull request starts a run on the head sha, and its check gates the merge", async () => {
    const { request, repo } = await fixture();
    await requireBuild(repo());

    expect((await openPull(request)).status).toBe(201);

    const runs = await repo().runs.list();
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({
      event: "pull_request",
      sha: HEAD,
      ref: "refs/heads/feature",
      status: "queued",
    });
    // The run records both ends of the comparison, not just the commit it built.
    expect((runs[0] as { pull?: unknown }).pull).toEqual({
      number: 1,
      baseRef: "main",
      baseSha: BASE,
    });
    expect((await repo().jobs.list()).map((job) => job.sha)).toEqual([HEAD]);

    const listed = (await (await request("/repos/acme/widgets/runs")).json()) as {
      runs: Array<Record<string, unknown>>;
    };
    expect(listed.runs[0]).toMatchObject({
      sha: HEAD,
      pull_number: 1,
      base_ref: "main",
      base_sha: BASE,
    });

    // The gate reads the branch's real tip, so a required check with no result blocks.
    const blocked = await request("/repos/acme/widgets/pulls/1/merge", {}, "PUT");
    expect(blocked.status).toBe(405);
    expect(((await blocked.json()) as { message: string }).message).toContain("“build”");

    // The check is named after the job and lands on the head sha, which is what
    // `gh pr checks 1` reads and what the gate above waits on.
    await runJob(request, repo(), "success");
    const check = (await repo().checkRuns.list()).find((candidate) => candidate.name === "build");
    expect(check?.headSha).toBe(HEAD);
    expect(check?.conclusion).toBe("success");

    const ready = (await (await request("/repos/acme/widgets/pulls/1")).json()) as {
      mergeable: boolean;
      mergeable_state: string;
    };
    expect(ready.mergeable).toBe(true);
    expect(ready.mergeable_state).toBe("clean");
  });

  // `gh pr create` goes over GraphQL, so the REST route alone would leave every pull
  // request a person actually opens without the check the pipeline declares.
  test("opening a pull request over GraphQL starts the same run", async () => {
    const { deps } = await fixture();
    const schema = createGraphQLSchema();
    const result = await graphql({
      schema,
      source: `mutation { createPullRequest(input: {
        repositoryId: "${btoa("Repositoryacme/widgets")}",
        baseRefName: "main",
        headRefName: "feature",
        title: "Change the widgets"
      }) { pullRequest { number } } }`,
      contextValue: {
        deps,
        claims: {
          sub: "user-1",
          login: "octocat",
          groups: ["korrekt:acme:write"],
          exp: NOW + 1000,
          iat: NOW,
        },
      },
    });
    expect(result.errors).toBeUndefined();

    const repo = deps.store.repo("acme/widgets");
    const runs = await repo.runs.list();
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ event: "pull_request", sha: HEAD, status: "queued" });
    expect((await repo.jobs.list()).map((job) => job.sha)).toEqual([HEAD]);
  });

  /**
   * The rollup `gh pr checks` reads, through the path it reads it: the pull's last commit,
   * then that commit's contexts. Asserting the store would not catch a resolver looking a
   * check up under the wrong identifier.
   */
  async function rollupChecks(deps: ApiDeps) {
    const result = await graphql({
      schema: createGraphQLSchema(),
      source: `{ repository(owner: "acme", name: "widgets") { pullRequest(number: 1) {
        commits(last: 1) { nodes { commit { statusCheckRollup { contexts(first: 10) {
          nodes { __typename ... on CheckRun { name status conclusion } }
        } } } } }
      } } }`,
      contextValue: {
        deps,
        claims: {
          sub: "user-1",
          login: "octocat",
          groups: ["korrekt:acme:write"],
          exp: NOW + 1000,
          iat: NOW,
        },
      },
    });
    if (result.errors?.length) throw new Error(result.errors.map((e) => e.message).join("; "));
    return (result.data as any).repository.pullRequest.commits.nodes[0].commit.statusCheckRollup
      .contexts.nodes;
  }

  test("a job nobody has run yet is a pending check, not an absent one", async () => {
    const { request, deps } = await fixture();
    expect((await openPull(request)).status).toBe(201);

    // The run is queued and no worker has reported. `gh pr checks` must say pending; an
    // empty rollup said "no checks reported", which hid a required check that was waiting.
    expect(await rollupChecks(deps)).toEqual([
      { __typename: "CheckRun", name: "build", status: "QUEUED", conclusion: null },
    ]);
  });

  test("a failed job is a failed check with its real conclusion", async () => {
    const { request, repo, deps } = await fixture();
    expect((await openPull(request)).status).toBe(201);
    await runJob(request, repo(), "failure");

    expect(await rollupChecks(deps)).toEqual([
      { __typename: "CheckRun", name: "build", status: "COMPLETED", conclusion: "FAILURE" },
    ]);
  });

  test("a job whose prerequisite failed is cancelled, not left pending forever", async () => {
    // Two jobs where the second can only start if the first succeeds. When the first
    // fails the second is never leased; a queued check for it would say "pending" for a
    // run that is already over.
    const ci = [
      "on: [pull_request]",
      "jobs:",
      "  build:",
      "    steps:",
      "      - run: bun test",
      "  after:",
      "    needs: [build]",
      "    steps:",
      "      - run: echo never reached",
    ].join("\n");
    const { request, repo, deps } = await fixture(ci);
    expect((await openPull(request)).status).toBe(201);
    await runJob(request, repo(), "failure");

    expect(await rollupChecks(deps)).toEqual([
      { __typename: "CheckRun", name: "build", status: "COMPLETED", conclusion: "FAILURE" },
      { __typename: "CheckRun", name: "after", status: "COMPLETED", conclusion: "SKIPPED" },
    ]);
  });

  test("a push to the head supersedes the run rather than duplicating it", async () => {
    const { request, repo, pushHead, deps } = await fixture();
    expect((await openPull(request)).status).toBe(201);

    const first = (await repo().runs.list())[0]!;
    // A worker has already claimed the old job when the new commit arrives.
    const leased = await leaseJob(repo(), { runner: "runner-1", leasedBy: "octocat", now: NOW });
    expect(leased?.runId).toBe(first.id);

    pushHead(HEAD2);
    await createPushTrigger(deps)({
      repoKey: "acme/widgets",
      ref: "refs/heads/feature",
      after: HEAD2,
    });

    // Synchronize: the record says the head moved, so the diff and the rollup read the
    // commit that is actually being reviewed.
    const moved = await repo().pulls.get("1");
    expect(moved?.headSha).toBe(HEAD2);
    // And the size describes the new head. Written with the move, because a stored size
    // that still names the old commit reads as "not measured" to every list.
    expect(moved?.stats).toMatchObject({ headSha: HEAD2, baseSha: BASE });

    const runs = (await repo().runs.list()).sort((left, right) => left.number - right.number);
    expect(runs).toHaveLength(2);
    expect(runs[0]!.status).toBe("cancelled");
    const live = runs.filter((run) => run.status === "queued" || run.status === "running");
    expect(live).toHaveLength(1);
    expect(live[0]).toMatchObject({ event: "pull_request", sha: HEAD2, ref: "refs/heads/feature" });
    // The superseded job was settled with it, so it can no longer report over the new run.
    expect((await repo().jobs.get(leased!.id))?.status).toBe("cancelled");
  });

  test("a push run for the same commit is superseded, and cannot overwrite the newer check", async () => {
    const { request, repo, deps } = await fixture();

    // A push landed before anyone opened the pull request, so it already has a run.
    await createPushTrigger(deps)({
      repoKey: "acme/widgets",
      ref: "refs/heads/feature",
      after: HEAD,
    });
    const pushRun = (await repo().runs.list())[0]!;
    expect(pushRun).toMatchObject({ event: "push", sha: HEAD });
    const stale = await leaseJob(repo(), { runner: "runner-1", leasedBy: "octocat", now: NOW });
    expect(stale?.runId).toBe(pushRun.id);

    expect((await openPull(request)).status).toBe(201);

    const runs = (await repo().runs.list()).sort((left, right) => left.number - right.number);
    expect(runs.map((run) => run.event)).toEqual(["push", "pull_request"]);
    expect(runs[0]!.status).toBe("cancelled");
    expect(runs[1]).toMatchObject({ event: "pull_request", sha: HEAD, status: "queued" });

    // The new run writes the check, under the job name, on the head sha.
    await runJob(request, repo(), "success");
    const check = async () =>
      (await repo().checkRuns.list()).find(
        (candidate) => candidate.name === "build" && candidate.headSha === HEAD,
      );

    expect((await check())?.conclusion).toBe("success");

    // The older run's worker may report late; it must not rewrite the newer result. A
    // cancelled job is settled, and `completeJob` refuses to touch it.
    const late = await completeJob(repo(), {
      jobId: stale!.id,
      leasedBy: "octocat",
      conclusion: "failure",
      now: NOW + 10,
    });
    expect(late?.status).toBe("cancelled");
    expect((await check())?.conclusion).toBe("success");
  });

  test("a pipeline that does not declare pull_request starts no run for a pull request", async () => {
    // A push-only pipeline is what most repositories keep, and the default when `on:` is
    // absent: a pull request gets no check, exactly as on GitHub, rather than a run of a
    // pipeline that never claimed the event.
    const { request, repo } = await fixture(
      ["on: [push]", "jobs:", "  build:", "    steps:", "      - run: bun test"].join("\n"),
    );

    expect((await openPull(request)).status).toBe(201);
    expect(await repo().runs.list()).toHaveLength(0);
    expect(await repo().checkRuns.list()).toHaveLength(0);
  });
});
