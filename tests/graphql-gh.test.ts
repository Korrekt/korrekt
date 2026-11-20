import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { graphql } from "graphql";

import type { ApiDeps } from "../src/api/v3/helpers";
import type { EnrouteClient } from "../src/enroute/api/client";
import { createGraphQLSchema } from "../src/api/graphql/schema";
import { createJsonlStore } from "../src/store/store";

const NOW = 1_700_000_000;
const BASE = "1".repeat(40);
const HEAD = "2".repeat(40);
const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "korrekt-graphql-gh-"));
  dirs.push(dir);
  const store = createJsonlStore({ dataDir: dir, lock: false });
  store.repositories.put(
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
  store.repo("acme/widgets").pulls.put(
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
  store.repo("acme/widgets").reviews.put(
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
  store.repo("acme/widgets").protections.put(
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
        refs: [
          { name: "refs/heads/main", objectId: BASE },
          { name: "refs/heads/feature", objectId: HEAD },
        ],
        defaultBranch: "refs/heads/main",
      };
    },
    async isAncestor() {
      return true;
    },
  } as unknown as EnrouteClient;

  const deps: ApiDeps = {
    enroute,
    store,
    registry: { keys: () => ["acme/widgets"] } as never,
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
  return { schema: createGraphQLSchema(), deps, claims };
}

async function run(
  source: string,
  context: ReturnType<typeof fixture>,
): Promise<Record<string, any>> {
  const result = await graphql({
    schema: context.schema,
    source,
    contextValue: { deps: context.deps, claims: context.claims },
  });
  if (result.errors?.length) throw new Error(result.errors.map((error) => error.message).join("; "));
  return result.data as Record<string, any>;
}

describe("gh graphql coverage", () => {
  test("repository counters reflect the projection", async () => {
    const context = fixture();
    context.deps.store.repo("acme/widgets").stars.put(
      { id: "octocat", version: 1, login: "octocat", createdAt: NOW },
      0,
    );
    context.deps.store.repo("acme/widgets").issues.put(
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

  test("pull request status fields used by gh pr status and checks", async () => {
    const context = fixture();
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
    expect(data.repository.pullRequest.baseRef.branchProtectionRule.requiresStrictStatusChecks).toBe(true);
    expect(data.repository.pullRequest.commits.nodes[0].commit.statusCheckRollup.contexts.nodes).toEqual([]);
  });

  test("search returns pull requests for gh pr status", async () => {
    const context = fixture();
    const data = await run(
      `query {
        search(query: "repo:acme/widgets state:open is:pr author:hubot", type: ISSUE, first: 10) {
          issueCount
          edges { node { ... on PullRequest { number title } } }
        }
      }`,
      context,
    );
    expect(data.search.issueCount).toBe(1);
    expect(data.search.edges[0].node.number).toBe(7);
  });

  test("an issue search returns issues, not only pull requests", async () => {
    const context = fixture();
    context.deps.store.repo("acme/widgets").issues.put(
      {
        id: "1",
        version: 1,
        number: 1,
        title: "Broken diff",
        body: "",
        state: "open",
        locked: false,
        author: { sub: "user-1", login: "octocat" },
        assignees: ["octocat"],
        labels: ["bug"],
        commentCount: 0,
        createdAt: NOW,
        updatedAt: NOW,
      },
      0,
    );

    const search = async (query: string) =>
      run(
        `{ search(query: "${query}", type: ISSUE, first: 10) {
          issueCount
          nodes { __typename ... on Issue { number title } ... on PullRequest { number title } }
        } }`,
        context,
      );

    const issuesOnly = await search("repo:acme/widgets is:issue");
    expect(issuesOnly.search.issueCount).toBe(1);
    expect(issuesOnly.search.nodes[0].__typename).toBe("Issue");
    expect(issuesOnly.search.nodes[0].title).toBe("Broken diff");

    const pullsOnly = await search("repo:acme/widgets is:pr");
    expect(pullsOnly.search.nodes.every((node: { __typename: string }) => node.__typename === "PullRequest")).toBe(true);

    const byAssignee = await search("repo:acme/widgets assignee:@me");
    expect(byAssignee.search.issueCount).toBe(1);

    const byLabel = await search("repo:acme/widgets label:bug");
    expect(byLabel.search.issueCount).toBe(1);

    const noMatch = await search("repo:acme/widgets label:security");
    expect(noMatch.search.issueCount).toBe(0);
  });

  test("resolves author:@me from the token", async () => {
    const context = fixture();
    const data = await run(
      `query {
        search(query: "repo:acme/widgets state:open is:pr author:@me", type: ISSUE, first: 10) {
          issueCount
          edges { node { ... on PullRequest { title } } }
        }
      }`,
      context,
    );
    expect(data.search.issueCount).toBe(0);

    context.claims.login = "hubot";
    const own = await run(
      `query {
        search(query: "repo:acme/widgets state:open is:pr author:@me", type: ISSUE, first: 10) {
          issueCount
          edges { node { ... on PullRequest { title } } }
        }
      }`,
      context,
    );
    expect(own.search.issueCount).toBe(1);
    expect(own.search.edges[0].node.title).toBe("Change");
  });

  test("a review-requested search is empty but shaped", async () => {
    const context = fixture();
    const data = await run(
      `query {
        search(query: "repo:acme/widgets state:open review-requested:", type: ISSUE, first: 10) {
          issueCount
          edges { node { ... on PullRequest { number } } }
        }
      }`,
      context,
    );
    expect(data.search.issueCount).toBe(0);
    expect(data.search.edges).toEqual([]);
  });

  test("pull request labels, assignees, review requests and comments resolve from records", async () => {
    const context = fixture();
    const bucket = context.deps.store.repo("acme/widgets");
    bucket.labels.put(
      {
        id: "bug",
        version: 1,
        name: "bug",
        color: "d73a4a",
        description: "Something is broken",
      },
      0,
    );

    const seeded = bucket.pulls.get("7")!;
    bucket.pulls.put(
      { ...seeded, version: seeded.version + 1, requestedReviewers: ["monalisa"] },
      seeded.version,
    );
    bucket.comments.put(
      {
        id: "comment-1",
        version: 1,
        subjectType: "pull",
        subjectNumber: 7,
        author: { sub: "user-2", login: "hubot" },
        body: "Ready for review",
        createdAt: NOW,
        updatedAt: NOW,
      },
      0,
    );

    // The shapes `gh pr view --json labels,assignees,reviewRequests,comments` asks for.
    const query = `query {
      repository(owner: "acme", name: "widgets") {
        pullRequest(number: 7) {
          labels(first: 100) { nodes { name color description } totalCount }
          assignees(first: 10) { nodes { login } totalCount }
          reviewRequests(first: 10) {
            nodes { requestedReviewer { __typename ... on User { login } } }
            totalCount
          }
          comments(first: 100) {
            nodes { author { login } body createdAt }
            totalCount
          }
        }
      }
    }`;

    const before = (await run(query, context)).repository.pullRequest;
    // Nothing writes a pull's label list yet, so the empty answer is the record's answer.
    expect(before.labels).toEqual({ nodes: [], totalCount: 0 });
    expect(before.reviewRequests).toEqual({
      nodes: [{ requestedReviewer: { __typename: "User", login: "monalisa" } }],
      totalCount: 1,
    });
    // A pull carries no assignees of its own, so the people it names are the reviewers.
    expect(before.assignees).toEqual({ nodes: [{ login: "monalisa" }], totalCount: 1 });
    expect(before.comments).toEqual({
      nodes: [
        { author: { login: "hubot" }, body: "Ready for review", createdAt: "2023-11-14T22:13:20.000Z" },
      ],
      totalCount: 1,
    });

    const current = bucket.pulls.get("7")!;
    // The projection is opaque JSON, so a record that does carry these lists is honoured
    // rather than overwritten by a constant — which is what `gh pr list` was printing.
    const withNames = {
      ...current,
      version: current.version + 1,
      labels: ["bug"],
      assignees: ["octocat"],
    };
    bucket.pulls.put(withNames, current.version);

    const after = (await run(query, context)).repository.pullRequest;
    expect(after.labels).toEqual({
      nodes: [{ name: "bug", color: "d73a4a", description: "Something is broken" }],
      totalCount: 1,
    });
    expect(after.assignees).toEqual({ nodes: [{ login: "octocat" }], totalCount: 1 });

    // A filter that `gh pr list --label` sends has to find the same pull the list shows.
    const search = await run(
      `{ search(query: "repo:acme/widgets label:bug", type: ISSUE, first: 10) {
        issueCount
        nodes { ... on PullRequest { number } }
      } }`,
      context,
    );
    expect(search.search.issueCount).toBe(1);
    expect(search.search.nodes).toEqual([{ number: 7 }]);
  });

  test("repository topics resolve from the projection", async () => {
    const context = fixture();
    const meta = context.deps.store.repositories.get("acme/widgets")!;
    context.deps.store.repositories.put(
      { ...meta, version: meta.version + 1, topics: ["forge", "git"] },
      meta.version,
    );

    const data = await run(
      `{ repository(owner: "acme", name: "widgets") {
        repositoryTopics(first: 10) { nodes { topic { name } } totalCount }
      } }`,
      context,
    );
    expect(data.repository.repositoryTopics).toEqual({
      nodes: [{ topic: { name: "forge" } }, { topic: { name: "git" } }],
      totalCount: 2,
    });
  });

  // Captured from `GH_DEBUG=api gh pr edit 1 --add-label smoke --add-assignee octocat`:
  // gh resolves the label against Repository.labels, the login against
  // Repository.assignableUsers, sets both through updatePullRequest, and then adds labels
  // through the labelable mutation on a *pull* id. Every one of those steps failed on a
  // missing field or a pull the mutation did not know about.
  test("a pull is labelable and assignable through the mutations gh uses", async () => {
    const context = fixture();
    const prId = btoa("PullRequestacme/widgets#7");
    const labelId = btoa("Labelacme/widgets#bug");
    const userId = btoa("Userhubot");

    const patched = await run(
      `mutation { updatePullRequest(input: {
        pullRequestId: "${prId}",
        assigneeIds: ["${userId}"],
        labelIds: ["${labelId}"]
      }) { pullRequest {
        labels(first: 10) { nodes { name } }
        assignees(first: 10) { nodes { login } }
      } } }`,
      context,
    );
    expect(patched.updatePullRequest.pullRequest).toEqual({
      labels: { nodes: [{ name: "bug" }] },
      assignees: { nodes: [{ login: "hubot" }] },
    });

    const extra = btoa("Labelacme/widgets#extra");
    const added = await run(
      `mutation { addLabelsToLabelable(input: {
        labelableId: "${prId}", labelIds: ["${extra}"]
      }) { labelable { ... on PullRequest { labels(first: 10) { nodes { name } } } } } }`,
      context,
    );
    expect(added.addLabelsToLabelable.labelable.labels.nodes.map((node: { name: string }) => node.name)).toEqual([
      "bug",
      "extra",
    ]);

    const resolved = await run(
      `{ repository(owner: "acme", name: "widgets") {
        labels(first: 10) { nodes { name } }
        assignableUsers(first: 10, query: "hubot") { nodes { login } }
        pullRequest(number: 7) { projectItems(first: 10) { totalCount pageInfo { hasNextPage } } }
      } }`,
      context,
    );
    expect(resolved.repository.assignableUsers).toEqual({ nodes: [{ login: "hubot" }] });
    expect(resolved.repository.pullRequest.projectItems).toEqual({
      totalCount: 0,
      pageInfo: { hasNextPage: false },
    });
    expect(resolved.repository.labels.nodes.map((node: { name: string }) => node.name)).toContain("bug");
  });
});
