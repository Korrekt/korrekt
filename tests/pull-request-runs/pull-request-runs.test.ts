import { describe, expect, test } from "bun:test";

import { graphql } from "graphql";
import { createGraphQLSchema } from "../../src/api/graphql/schema";
import type { ApiDeps } from "../../src/api/v3/helpers";
import { completeJob, leaseJob } from "../../src/ci/queue";
import { createPushTrigger } from "../../src/ci/trigger";
import { BASE, HEAD, HEAD2, NOW, fixture, openPull, requireBuild, runJob } from "./fixtures";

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
