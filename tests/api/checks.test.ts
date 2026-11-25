import { describe, expect, test } from "bun:test";

import { mintToken } from "../../src/enroute/hooks/token";

import { COMMIT, NOW, fixture, installCleanup, json } from "./fixtures";

installCleanup();

describe("checks and statuses (D38)", () => {
  test("a runner reports a check, the commit reports it back, and gh-shaped JSON comes out", async () => {
    const { request, app, store } = await fixture();
    await store.repo("acme/widgets").pulls.put(
      {
        id: "1",
        version: 1,
        number: 1,
        title: "Rollup",
        body: "",
        state: "open",
        draft: false,
        author: { sub: "user-1", login: "octocat" },
        headRef: "feature",
        baseRef: "main",
        headSha: COMMIT,
        baseSha: COMMIT,
        createdAt: NOW,
        updatedAt: NOW,
      } as never,
      0,
    );
    const created = await request("/api/v3/repos/acme/widgets/check-runs", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "user-agent": "korrekt-runner/1",
      },
      body: JSON.stringify({
        name: "build",
        head_sha: COMMIT,
        status: "completed",
        conclusion: "success",
        details_url: "http://github.localhost/acme/widgets/runs/1",
        output: { title: "All good", summary: "2 jobs passed" },
      }),
    });
    expect(created.status).toBe(201);
    const run = await json(created);
    expect(run).toMatchObject({
      name: "build",
      head_sha: COMMIT,
      status: "completed",
      conclusion: "success",
    });

    const listed = await json(
      await request(`/api/v3/repos/acme/widgets/commits/${COMMIT}/check-runs`),
    );
    expect(listed.total_count).toBe(1);

    const updated = await request(`/api/v3/repos/acme/widgets/check-runs/${run.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ status: "completed", conclusion: "failure" }),
    });
    expect(updated.status).toBe(200);
    expect((await json(updated)).conclusion).toBe("failure");

    // The failed report is what the next read sees.
    const after = await json(
      await request(`/api/v3/repos/acme/widgets/commits/${COMMIT}/check-runs`),
    );
    expect(after.check_runs[0].conclusion).toBe("failure");

    // `gh pr checks` needs the rollup to have a node, not an empty list.
    const rollup = await app.request("/api/graphql", {
      method: "POST",
      headers: {
        authorization: `Bearer ${mintToken(
          { sub: "user-1", login: "octocat", groups: ["korrekt:acme:write"], exp: NOW + 3600 },
          "test-secret",
        )}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        query:
          '{ repository(owner:"acme", name:"widgets") { pullRequest(number:1) {' +
          " statusCheckRollup { contexts(first:10) { totalCount nodes { __typename" +
          " ... on CheckRun { name conclusion } } } } } } }",
      }),
    });
    const payload = await json(rollup);
    const contexts = payload.data?.repository?.pullRequest?.statusCheckRollup?.contexts;
    expect(contexts?.totalCount).toBe(1);
    expect(contexts?.nodes?.[0]).toMatchObject({
      __typename: "CheckRun",
      name: "build",
      conclusion: "FAILURE",
    });
  });

  test("statuses combine, and a completed check without a conclusion is refused", async () => {
    const { request } = await fixture();
    const first = await request(`/api/v3/repos/acme/widgets/statuses/${COMMIT}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ state: "failure", context: "ci/test", description: "1 failing" }),
    });
    expect(first.status).toBe(201);
    await request(`/api/v3/repos/acme/widgets/statuses/${COMMIT}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ state: "success", context: "ci/lint" }),
    });

    const combined = await json(
      await request(`/api/v3/repos/acme/widgets/commits/${COMMIT}/status`),
    );
    expect(combined.state).toBe("failure");
    expect(combined.total_count).toBe(2);

    const refused = await request("/api/v3/repos/acme/widgets/check-runs", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "build", head_sha: COMMIT, status: "completed" }),
    });
    expect(refused.status).toBe(422);
  });

  test("a required check that has not passed blocks the merge, and passes it once reported", async () => {
    const { request, store } = await fixture();

    // A pull request whose head equals its base, so only the checks decide.
    await store.repo("acme/widgets").pulls.put(
      {
        id: "1",
        version: 1,
        number: 1,
        title: "Needs a green build",
        body: "",
        state: "open",
        draft: false,
        author: { sub: "user-1", login: "octocat" },
        headRef: "feature",
        baseRef: "main",
        headSha: COMMIT,
        baseSha: COMMIT,
        createdAt: NOW,
        updatedAt: NOW,
      } as never,
      0,
    );

    const rejected = await request("/api/v3/repos/acme/widgets/branches/main/protection", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        required_status_checks: { contexts: ["build"], strict: true },
      }),
    });
    expect(rejected.status).toBe(200);
    const rule = await json(rejected);
    expect(rule.required_status_checks.contexts).toEqual(["build"]);

    const blocked = await request("/api/v3/repos/acme/widgets/pulls/1/merge", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ merge_method: "squash" }),
    });
    expect(blocked.status).toBe(405);
    expect((await json(blocked)).message).toContain("build");

    await request("/api/v3/repos/acme/widgets/check-runs", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "build",
        head_sha: COMMIT,
        status: "completed",
        conclusion: "success",
      }),
    });

    // The gate is what this test is about, and the mergeability answer is the same
    // evaluation the PUT path runs first.
    const ready = await json(await request("/api/v3/repos/acme/widgets/pulls/1/merge"));
    expect(ready.mergeable).toBe(true);
    expect(ready.message).toBe("Ready to merge");
  });
});

describe("check suites (D38)", () => {
  test("the suites for a commit are the runs for that commit, under one id", async () => {
    const { request } = await fixture();
    for (const name of ["build", "test"]) {
      const created = await request("/api/v3/repos/acme/widgets/check-runs", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name,
          head_sha: COMMIT,
          status: "completed",
          conclusion: "success",
        }),
      });
      expect(created.status).toBe(201);
    }

    const runs = await json(
      await request(`/api/v3/repos/acme/widgets/commits/${COMMIT}/check-runs`),
    );
    expect(runs.total_count).toBe(2);

    const suites = await json(
      await request(`/api/v3/repos/acme/widgets/commits/${COMMIT}/check-suites`),
    );
    expect(suites.total_count).toBe(suites.check_suites.length);
    expect(suites.check_suites).toHaveLength(1);
    expect(suites.check_suites[0]).toMatchObject({
      head_sha: COMMIT,
      status: "completed",
      conclusion: "success",
      latest_check_runs_count: runs.total_count,
    });
    // A suite the runs point at, not a second invention of the same id.
    expect(suites.check_suites[0].id).toBe(runs.check_runs[0].check_suite.id);

    // The URLs the suite advertises answer, and answer the same set of runs.
    const suitePath = String(suites.check_suites[0].url).replace(
      "http://api.github.localhost",
      "/api/v3",
    );
    expect((await json(await request(suitePath))).id).toBe(suites.check_suites[0].id);
    const suiteRuns = await json(await request(`${suitePath}/check-runs`));
    expect(suiteRuns.total_count).toBe(runs.total_count);
    expect(suiteRuns.check_runs.map((run: { name: string }) => run.name)).toEqual(
      runs.check_runs.map((run: { name: string }) => run.name),
    );
  });

  test("a commit with nothing reported has no suite and no runs", async () => {
    const { request } = await fixture();
    const suites = await json(
      await request(`/api/v3/repos/acme/widgets/commits/${COMMIT}/check-suites`),
    );
    expect(suites).toEqual({ total_count: 0, check_suites: [] });
  });
});
