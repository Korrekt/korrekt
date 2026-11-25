import { describe, expect, test } from "bun:test";

import { HEAD, NOW, fixture, run } from "./fixtures";

describe("gh graphql coverage", () => {
  test("repository counters reflect the projection", async () => {
    const context = await fixture();
    await context.deps.store
      .repo("acme/widgets")
      .stars.put({ id: "octocat", version: 1, login: "octocat", createdAt: NOW }, 0);
    await context.deps.store.repo("acme/widgets").issues.put(
      {
        id: "1",
        version: 1,
        number: 1,
        title: "Open",
        body: "",
        state: "open",
        locked: false,
        author: { sub: "user-1", login: "octocat" },
        assignees: [],
        labels: [],
        commentCount: 0,
        createdAt: NOW,
        updatedAt: NOW,
      },
      0,
    );

    const data = await run(
      `{ repository(owner: "acme", name: "widgets") {
        stargazerCount issueCount openIssueCount pullRequestCount openPullRequestCount
      } }`,
      context,
    );
    expect(data.repository).toEqual({
      stargazerCount: 1,
      issueCount: 1,
      openIssueCount: 1,
      pullRequestCount: 1,
      openPullRequestCount: 1,
    });
  });

  test("a pull request's size comes from the record, never from a diff in a resolver", async () => {
    const context = await fixture();
    const pulls = context.deps.store.repo("acme/widgets").pulls;
    const record = await pulls.get("7");
    expect(record).toBeTruthy();
    // Measured for these tips, so the resolver may report it: `gh pr view --json additions`
    // reads this object, and a zero here was the number it printed for a three-line pull.
    await pulls.put(
      {
        ...record!,
        version: record!.version + 1,
        stats: {
          headSha: record!.headSha,
          baseSha: record!.baseSha,
          additions: 3,
          deletions: 1,
          changedFiles: 2,
        },
      },
      record!.version,
    );

    const data = await run(
      `{ repository(owner: "acme", name: "widgets") {
        pullRequest(number: 7) { additions deletions changedFiles }
      } }`,
      context,
    );
    expect(data.repository.pullRequest).toEqual({
      additions: 3,
      deletions: 1,
      changedFiles: 2,
    });
  });

  test("stats measured for a different head are not reported as this head's", async () => {
    const context = await fixture();
    const pulls = context.deps.store.repo("acme/widgets").pulls;
    const record = await pulls.get("7");
    await pulls.put(
      {
        ...record!,
        version: record!.version + 1,
        stats: {
          headSha: "f".repeat(40),
          baseSha: record!.baseSha,
          additions: 9,
          deletions: 9,
          changedFiles: 9,
        },
      },
      record!.version,
    );

    const data = await run(
      `{ repository(owner: "acme", name: "widgets") {
        pullRequest(number: 7) { additions deletions changedFiles }
      } }`,
      context,
    );
    expect(data.repository.pullRequest).toEqual({ additions: 0, deletions: 0, changedFiles: 0 });
  });

  test("pull request status fields used by gh pr status and checks", async () => {
    const context = await fixture();
    const data = await run(
      `query {
        repository(owner: "acme", name: "widgets") {
          pullRequest(number: 7) {
            number
            latestReviews(first: 10) { nodes { state } }
            baseRef { name branchProtectionRule { requiresStrictStatusChecks } }
            commits(last: 1) {
              nodes {
                commit {
                  statusCheckRollup {
                    contexts(first: 10) { nodes { __typename } }
                  }
                }
              }
            }
          }
        }
      }`,
      context,
    );
    expect(data.repository.pullRequest.number).toBe(7);
    expect(data.repository.pullRequest.latestReviews.nodes[0].state).toBe("APPROVED");
    expect(
      data.repository.pullRequest.baseRef.branchProtectionRule.requiresStrictStatusChecks,
    ).toBe(true);
    expect(
      data.repository.pullRequest.commits.nodes[0].commit.statusCheckRollup.contexts.nodes,
    ).toEqual([]);
  });

  test("the status rollup finds the checks on the pull's head, not under a node id", async () => {
    const context = await fixture();
    const checkRuns = context.deps.store.repo("acme/widgets").checkRuns;
    // A re-run of one check and a check that has never reported: the first is superseded
    // by the second (a rollup answers the current result), the third is pending, not
    // passed and not failed.
    await checkRuns.put(
      {
        id: "run-1",
        version: 1,
        name: "build",
        headSha: HEAD,
        status: "completed",
        conclusion: "failure",
        startedAt: NOW - 100,
        completedAt: NOW - 50,
      },
      0,
    );
    await checkRuns.put(
      {
        id: "run-2",
        version: 1,
        name: "build",
        headSha: HEAD,
        status: "completed",
        conclusion: "success",
        startedAt: NOW - 40,
        completedAt: NOW - 10,
      },
      0,
    );
    await checkRuns.put(
      { id: "run-3", version: 1, name: "lint", headSha: HEAD, status: "queued", startedAt: NOW },
      0,
    );

    const data = await run(
      `query {
        repository(owner: "acme", name: "widgets") {
          pullRequest(number: 7) {
            commits(last: 1) {
              nodes {
                commit {
                  statusCheckRollup {
                    contexts(first: 10) {
                      nodes {
                        __typename
                        ... on CheckRun { name status conclusion detailsUrl }
                      }
                    }
                  }
                }
              }
            }
          }
        }
      }`,
      context,
    );

    // `gh pr checks` reads this path: `pullRequest.commits(last: 1)`. The commit's `id` is
    // a GraphQL node id and not a sha, so resolving checks from it found none and the CLI
    // printed "no checks reported" while real runs sat in the store.
    const nodes =
      data.repository.pullRequest.commits.nodes[0].commit.statusCheckRollup.contexts.nodes;
    expect(nodes).toEqual([
      {
        __typename: "CheckRun",
        name: "build",
        status: "COMPLETED",
        conclusion: "SUCCESS",
        detailsUrl: null,
      },
      {
        __typename: "CheckRun",
        name: "lint",
        status: "QUEUED",
        conclusion: null,
        detailsUrl: null,
      },
    ]);
  });

  test("a number that names nothing is an error, and a pull number is a pull", async () => {
    const context = await fixture();

    // GitHub answers these with an error, not null; a null made gh print a zero-valued
    // record — or "issue was not found but GraphQL reported no error" — and exit 0.
    await expect(
      run(
        `{ repository(owner: "acme", name: "widgets") { pullRequest(number: 999) { number } } }`,
        context,
      ),
    ).rejects.toThrow("Could not resolve to a PullRequest with the number of 999.");
    await expect(
      run(
        `{ repository(owner: "acme", name: "widgets") { issue(number: 999) { number } } }`,
        context,
      ),
    ).rejects.toThrow("Could not resolve to an Issue with the number of 999.");
    await expect(
      run(
        `{ repository(owner: "acme", name: "widgets") { issueOrPullRequest(number: 999) { __typename } } }`,
        context,
      ),
    ).rejects.toThrow("Could not resolve to an issue or pull request with the number of 999.");

    // Issues and pulls share a number sequence; the union is how `gh issue view` asks,
    // so a pull number has to resolve as a pull rather than as "not found".
    const union = await run(
      `{ repository(owner: "acme", name: "widgets") { issueOrPullRequest(number: 7) { __typename ... on PullRequest { number title } } } }`,
      context,
    );
    expect(union.repository.issueOrPullRequest).toEqual({
      __typename: "PullRequest",
      number: 7,
      title: "Change",
    });
  });
});
