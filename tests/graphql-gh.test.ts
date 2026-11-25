import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { graphql } from "graphql";

import { nodeId, type ApiDeps } from "../src/api/v3/helpers";
import type { EnrouteClient } from "../src/enroute/api/client";
import { createApp } from "../src/app";
import { createSessionService } from "../src/auth/session";
import { createGraphQLSchema } from "../src/api/graphql/schema";
import { mintToken } from "../src/enroute/hooks/token";
import { createJsonlStore } from "../src/store/store";
import type { ReleaseRecord } from "../src/store/types";

const NOW = 1_700_000_000;
const BASE = "1".repeat(40);
const HEAD = "2".repeat(40);
const MID = "4".repeat(40);
const TREE = "3".repeat(40);
const dirs: string[] = [];

/** What `ListCommits` hands back for one commit, in the shape Enroute decodes it to. */
function commitOf(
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

async function fixture(options: { ancestor?: boolean } = {}) {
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

async function run(
  source: string,
  context: Awaited<ReturnType<typeof fixture>>,
  claims: Record<string, unknown> = context.claims,
): Promise<Record<string, any>> {
  const result = await graphql({
    schema: context.schema,
    source,
    contextValue: { deps: context.deps, claims },
  });
  if (result.errors?.length)
    throw new Error(result.errors.map((error) => error.message).join("; "));
  return result.data as Record<string, any>;
}

/**
 * Makes the fake client serve one tree. The resolvers only ask for paths and for the
 * opening text of at most one blob, so an object id per path is fidelity enough.
 */
function serveTree(
  context: Awaited<ReturnType<typeof fixture>>,
  blobs: Record<string, string>,
): void {
  const ids = new Map<string, string>();
  const contents = new Map<string, string>();
  Object.entries(blobs).forEach(([path, text], index) => {
    const objectId = (index + 1).toString(16).padStart(40, "0");
    ids.set(path, objectId);
    contents.set(objectId, text);
  });

  const enroute = context.deps.enroute as unknown as {
    listTree: (key: string, objectId: string) => Promise<unknown>;
    getObject: (key: string, objectId: string) => Promise<unknown>;
  };
  enroute.listTree = async () => ({
    entries: [...ids].map(([path, objectId]) => ({ path, kind: "blob" as const, objectId })),
    truncated: false,
  });
  enroute.getObject = async (_key: string, objectId: string) => {
    const text = contents.get(objectId);
    if (text === undefined) throw new Error(`unexpected object ${objectId}`);
    const data = new TextEncoder().encode(text);
    return { header: { kind: "blob" as const, size: data.length }, data };
  };
}

const MIT_TEXT = [
  "MIT License",
  "",
  "Copyright (c) 2026 Acme",
  "",
  "Permission is hereby granted, free of charge, to any person obtaining a copy",
  'of this software and associated documentation files (the "Software"), to deal',
  "in the Software without restriction, including without limitation the rights",
  "to use, copy, modify, merge, publish, distribute, sublicense, and/or sell",
  "copies of the Software, and to permit persons to whom the Software is",
  "furnished to do so, subject to the following conditions:",
  "",
  "The above copyright notice and this permission notice shall be included in all",
  "copies or substantial portions of the Software.",
  "",
  'THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND.',
].join("\n");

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

  test("createRepository runs the REST create path, audit record included", async () => {
    const context = await fixture();
    const data = await run(
      `mutation RepositoryCreate {
        createRepository(input: {
          name: "gadgets",
          description: "Created over GraphQL",
          visibility: PRIVATE,
          ownerId: "${nodeId("Organization", "acme")}",
          hasIssuesEnabled: true,
          hasWikiEnabled: true
        }) {
          repository { id name owner { login } url isPrivate }
        }
      }`,
      context,
    );

    expect(context.createdKeys).toEqual(["acme/gadgets"]);
    expect(data.createRepository.repository).toMatchObject({
      name: "gadgets",
      owner: { login: "acme" },
      url: "http://github.localhost/acme/gadgets",
      isPrivate: true,
    });

    const meta = await context.deps.store.repositories.get("acme/gadgets");
    expect(meta).toMatchObject({ private: true, description: "Created over GraphQL" });
    // The trunk rule every REST-created repository gets; a second create path that forgot
    // it would hand `gh repo create` an unprotected default branch.
    expect(await context.deps.store.repo("acme/gadgets").protections.has("refs/heads/main")).toBe(
      true,
    );
    const audit = await context.deps.store.audit.list();
    expect(
      audit.find((entry) => entry.action === "repo.create" && entry.scope === "acme/gadgets"),
    ).toMatchObject({ actor: { login: "octocat" }, target: "acme/gadgets" });
  });

  test("createRepository refuses a name the REST route refuses", async () => {
    const context = await fixture();
    await expect(
      run(
        `mutation {
          createRepository(input: { name: "bad name!", visibility: PRIVATE }) {
            repository { name }
          }
        }`,
        context,
      ),
    ).rejects.toThrow("Repository name is invalid.");
    expect(context.createdKeys).toEqual([]);
  });

  test("search returns pull requests for gh pr status", async () => {
    const context = await fixture();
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
    const context = await fixture();
    await context.deps.store.repo("acme/widgets").issues.put(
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
    expect(
      pullsOnly.search.nodes.every(
        (node: { __typename: string }) => node.__typename === "PullRequest",
      ),
    ).toBe(true);

    const byAssignee = await search("repo:acme/widgets assignee:@me");
    expect(byAssignee.search.issueCount).toBe(1);

    const byLabel = await search("repo:acme/widgets label:bug");
    expect(byLabel.search.issueCount).toBe(1);

    const noMatch = await search("repo:acme/widgets label:security");
    expect(noMatch.search.issueCount).toBe(0);
  });

  test("resolves author:@me from the token", async () => {
    const context = await fixture();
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
    const context = await fixture();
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

  // Captured from `gh status`: each section is a search carrying `state:open
  // archived:false` and `@me` — `assignee:@me`, `review-requested:@me`, `mentions:@me`.
  // The resolver this replaced answered any `review-requested:` with an empty page and
  // silently ignored `mentions:` and `archived:`, so the CLI showed one section of three.
  test("gh status finds one pull request in Assigned, Review Requests and Mentions", async () => {
    const context = await fixture();
    const bucket = context.deps.store.repo("acme/widgets");
    const seeded = (await bucket.pulls.get("7"))!;
    await bucket.pulls.put(
      {
        ...seeded,
        version: seeded.version + 1,
        assignees: ["octocat"],
        requestedReviewers: ["octocat"],
      },
      seeded.version,
    );
    await bucket.comments.put(
      {
        id: "mention-1",
        version: 1,
        subjectType: "pull",
        subjectNumber: 7,
        author: { sub: "user-2", login: "hubot" },
        body: "cc @octocat, can you take this?",
        createdAt: NOW,
        updatedAt: NOW,
      },
      0,
    );
    // Open, unassigned, nobody asked to review and nobody named it. It must not appear in
    // any section, or `mentions:` would be the match-everything bug in a new place.
    await bucket.pulls.put(
      { ...seeded, id: "8", version: 1, number: 8, title: "Unrelated", updatedAt: NOW + 5 },
      0,
    );

    const section = async (qualifier: string) => {
      const data = await run(
        `{ search(query: "repo:acme/widgets ${qualifier}:@me state:open archived:false", type: ISSUE, first: 10) {
          issueCount
          nodes { ... on PullRequest { number } }
        } }`,
        context,
      );
      return data.search as { issueCount: number; nodes: Array<{ number: number }> };
    };

    const assigned = await section("assignee");
    expect(assigned.issueCount).toBe(1);
    expect(assigned.nodes.map((node) => node.number)).toEqual([7]);

    const requested = await section("review-requested");
    expect(requested.issueCount).toBe(1);
    expect(requested.nodes.map((node) => node.number)).toEqual([7]);

    const mentioned = await section("mentions");
    expect(mentioned.issueCount).toBe(1);
    expect(mentioned.nodes.map((node) => node.number)).toEqual([7]);
  });

  test("mentions: answers issues, and the viewer's own words do not count", async () => {
    const context = await fixture();
    const bucket = context.deps.store.repo("acme/widgets");
    await bucket.issues.put(
      {
        id: "1",
        version: 1,
        number: 1,
        title: "Reported",
        body: "Something is wrong",
        state: "open",
        locked: false,
        author: { sub: "user-2", login: "hubot" },
        assignees: [],
        labels: [],
        commentCount: 1,
        createdAt: NOW,
        updatedAt: NOW,
      },
      0,
    );
    await bucket.issues.put(
      {
        id: "2",
        version: 1,
        number: 2,
        title: "Self-referential",
        body: "Notes",
        state: "open",
        locked: false,
        author: { sub: "user-1", login: "octocat" },
        assignees: [],
        labels: [],
        commentCount: 1,
        createdAt: NOW + 5,
        updatedAt: NOW + 5,
      },
      0,
    );
    await bucket.comments.put(
      {
        id: "1",
        version: 1,
        subjectType: "issue",
        subjectNumber: 1,
        author: { sub: "user-2", login: "hubot" },
        body: "ping @octocat",
        createdAt: NOW,
        updatedAt: NOW,
      },
      0,
    );
    // Written by the viewer: naming yourself does not put the issue on your own status.
    await bucket.comments.put(
      {
        id: "2",
        version: 1,
        subjectType: "issue",
        subjectNumber: 2,
        author: { sub: "user-1", login: "octocat" },
        body: "leaving @octocat a note",
        createdAt: NOW,
        updatedAt: NOW,
      },
      0,
    );

    const data = await run(
      `{ search(query: "repo:acme/widgets mentions:@me state:open archived:false", type: ISSUE, first: 10) {
        issueCount
        nodes { ... on Issue { number } }
      } }`,
      context,
    );
    expect(data.search.issueCount).toBe(1);
    expect(data.search.nodes).toEqual([{ number: 1 }]);
  });

  // The sort is not a second ordering: `sort:updated-desc` is the default in both halves,
  // and `gh status` prints the first row it gets, so the two sequences must be equal.
  test("sort:updated-desc orders GraphQL and REST identically", async () => {
    const context = await fixture();
    const bucket = context.deps.store.repo("acme/widgets");
    const pull = (await bucket.pulls.get("7"))!;
    await bucket.pulls.put(
      { ...pull, version: pull.version + 1, updatedAt: NOW + 20 },
      pull.version,
    );
    await bucket.issues.put(
      {
        id: "1",
        version: 1,
        number: 1,
        title: "Older",
        body: "",
        state: "open",
        locked: false,
        author: { sub: "user-2", login: "hubot" },
        assignees: [],
        labels: [],
        commentCount: 0,
        createdAt: NOW,
        updatedAt: NOW + 10,
      },
      0,
    );
    await bucket.issues.put(
      {
        id: "2",
        version: 1,
        number: 2,
        title: "Newer",
        body: "",
        state: "open",
        locked: false,
        author: { sub: "user-2", login: "hubot" },
        assignees: [],
        labels: [],
        commentCount: 0,
        createdAt: NOW,
        updatedAt: NOW + 30,
      },
      0,
    );

    const graphqlOrder = async (query: string) => {
      const data = await run(
        `{ search(query: "${query}", type: ISSUE, first: 10) {
          nodes { ... on Issue { number } ... on PullRequest { number } }
        } }`,
        context,
      );
      return (data.search.nodes as Array<{ number: number }>).map((node) => node.number);
    };
    const restOrder = async (query: string) =>
      (await context.restSearch(query)).items.map((item) => item.number);

    const newestFirst = "repo:acme/widgets sort:updated-desc";
    expect(await graphqlOrder(newestFirst)).toEqual([2, 7, 1]);
    expect(await restOrder(newestFirst)).toEqual([2, 7, 1]);

    const oldestFirst = "repo:acme/widgets sort:created-asc";
    expect(await graphqlOrder(oldestFirst)).toEqual(await restOrder(oldestFirst));
  });

  test("pull request labels, assignees, review requests and comments resolve from records", async () => {
    const context = await fixture();
    const bucket = context.deps.store.repo("acme/widgets");
    await bucket.labels.put(
      {
        id: "bug",
        version: 1,
        name: "bug",
        color: "d73a4a",
        description: "Something is broken",
      },
      0,
    );

    const seeded = (await bucket.pulls.get("7"))!;
    await bucket.pulls.put(
      { ...seeded, version: seeded.version + 1, requestedReviewers: ["monalisa"] },
      seeded.version,
    );
    await bucket.comments.put(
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
        {
          author: { login: "hubot" },
          body: "Ready for review",
          createdAt: "2023-11-14T22:13:20.000Z",
        },
      ],
      totalCount: 1,
    });

    const current = (await bucket.pulls.get("7"))!;
    // The projection is opaque JSON, so a record that does carry these lists is honoured
    // rather than overwritten by a constant — which is what `gh pr list` was printing.
    const withNames = {
      ...current,
      version: current.version + 1,
      labels: ["bug"],
      assignees: ["octocat"],
    };
    await bucket.pulls.put(withNames, current.version);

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
    const context = await fixture();
    const meta = (await context.deps.store.repositories.get("acme/widgets"))!;
    await context.deps.store.repositories.put(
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
    const context = await fixture();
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
    expect(
      added.addLabelsToLabelable.labelable.labels.nodes.map((node: { name: string }) => node.name),
    ).toEqual(["bug", "extra"]);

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
    expect(resolved.repository.labels.nodes.map((node: { name: string }) => node.name)).toContain(
      "bug",
    );
  });

  // Captured from `GH_DEBUG=api gh repo view acme/widgets --json
  // latestRelease,languages,licenseInfo,primaryLanguage`: one query carries all four fields,
  // and three of them were absent here, so the whole command died on a schema error.
  test("repo view --json reports the languages in the default branch tree", async () => {
    const context = await fixture();
    serveTree(context, {
      "README.md": "# widgets",
      "src/index.ts": "export const a = 1;",
      "src/util.ts": "export const b = 2;",
    });

    const data = await run(
      `{ repository(owner: "acme", name: "widgets") {
        primaryLanguage { name }
        languages(first: 100) { totalSize edges { size node { name } } }
      } }`,
      context,
    );

    const languages = data.repository.languages as {
      totalSize: number;
      edges: Array<{ size: number; node: { name: string } }>;
    };
    expect(languages.totalSize).toBe(3);

    // Percentages the way `gh repo view` renders them: the share of the language-bearing
    // files, which is what the sizes here count.
    const percentages = languages.edges.map((edge) => ({
      name: edge.node.name,
      percent: (edge.size / languages.totalSize) * 100,
    }));
    expect(percentages.map((entry) => entry.name).sort()).toEqual(["Markdown", "TypeScript"]);
    expect(percentages.reduce((sum, entry) => sum + entry.percent, 0)).toBeCloseTo(100, 6);
    expect(data.repository.primaryLanguage).toEqual({ name: "TypeScript" });
  });

  test("an MIT LICENSE file resolves licenseInfo", async () => {
    const context = await fixture();
    serveTree(context, { LICENSE: MIT_TEXT, "src/index.ts": "export const a = 1;" });

    const data = await run(
      `{ repository(owner: "acme", name: "widgets") { licenseInfo { key name nickname spdxId } } }`,
      context,
    );
    expect(data.repository.licenseInfo).toEqual({
      key: "mit",
      name: "MIT License",
      nickname: "MIT",
      spdxId: "MIT",
    });
  });

  test("a repository with no licence file reports licenseInfo null", async () => {
    const context = await fixture();
    serveTree(context, { "README.md": "# widgets", "src/index.ts": "export const a = 1;" });

    const data = await run(
      `{ repository(owner: "acme", name: "widgets") { licenseInfo { spdxId } } }`,
      context,
    );
    expect(data.repository.licenseInfo).toBeNull();
  });

  // A licence file whose text matches nothing this forge knows is not a licence it can name:
  // `gh repo view` shows whatever it is given as fact, so a guess is worse than `null`.
  test("a LICENSE whose text is unrecognised reports null, not a guess", async () => {
    const context = await fixture();
    serveTree(context, {
      "LICENSE.txt": "All rights reserved. Ask the author before you do anything.",
      "src/index.ts": "export const a = 1;",
    });

    const data = await run(
      `{ repository(owner: "acme", name: "widgets") { licenseInfo { spdxId } } }`,
      context,
    );
    expect(data.repository.licenseInfo).toBeNull();
  });

  test("a tree that cannot be read answers null rather than a guessed language", async () => {
    const context = await fixture();
    (context.deps.enroute as unknown as { listTree: () => Promise<never> }).listTree = async () => {
      throw new Error("object store unavailable");
    };

    const data = await run(
      `{ repository(owner: "acme", name: "widgets") {
        primaryLanguage { name }
        languages(first: 100) { totalSize edges { size } }
        licenseInfo { spdxId }
      } }`,
      context,
    );
    expect(data.repository.primaryLanguage).toBeNull();
    expect(data.repository.languages).toEqual({ totalSize: 0, edges: [] });
    expect(data.repository.licenseInfo).toBeNull();
  });

  test("latestRelease is null without releases and the newest when there are", async () => {
    const context = await fixture();
    const query = `{ repository(owner: "acme", name: "widgets") {
      latestRelease { tagName name url }
    } }`;

    const empty = await run(query, context);
    expect(empty.repository.latestRelease).toBeNull();

    const bucket = context.deps.store.repo("acme/widgets");
    const author = { sub: "user-1", login: "octocat" };
    const release = (
      id: string,
      tagName: string,
      name: string,
      createdAt: number,
      draft = false,
    ): ReleaseRecord => ({
      id,
      version: 1,
      tagName,
      name,
      body: "",
      draft,
      prerelease: false,
      target: "main",
      author,
      createdAt,
      assets: [],
    });

    await bucket.releases.put(release("1", "v1.0.0", "First", NOW), 0);
    await bucket.releases.put(release("2", "v1.1.0", "Second", NOW + 60), 0);
    // A draft has not been published, so it is not the repository's latest release.
    await bucket.releases.put(release("3", "v9.0.0", "Draft", NOW + 120, true), 0);

    const data = await run(query, context);
    expect(data.repository.latestRelease).toEqual({
      tagName: "v1.1.0",
      name: "Second",
      url: "http://github.localhost/acme/widgets/releases/tag/v1.1.0",
    });

    // gh release list reads the connection, and marks the same release latest.
    const listed = await run(
      `{ repository(owner: "acme", name: "widgets") {
        releases(first: 2, orderBy: {field: CREATED_AT, direction: DESC}) {
          totalCount nodes { tagName isLatest isDraft }
        }
      } }`,
      context,
    );
    expect(listed.repository.releases.totalCount).toBe(3);
    expect(listed.repository.releases.nodes).toEqual([
      { tagName: "v9.0.0", isLatest: false, isDraft: true },
      { tagName: "v1.1.0", isLatest: true, isDraft: false },
    ]);

    // `gh release delete` asks for the release by tag and its database id, then issues the
    // REST delete with that id. Without the field the command failed before deleting.
    const byTag = await run(
      `{ repository(owner: "acme", name: "widgets") {
        release(tagName: "v1.1.0") { databaseId tagName isDraft }
      } }`,
      context,
    );
    expect(byTag.repository.release).toEqual({
      databaseId: expect.any(Number),
      tagName: "v1.1.0",
      isDraft: false,
    });
    expect(
      (
        await run(
          `{ repository(owner: "acme", name: "widgets") { release(tagName: "v0") { tagName } } }`,
          context,
        )
      ).repository.release,
    ).toBeNull();
  });

  // Three more shapes a live `gh` sweep sent, each of which failed the whole command before
  // its field or argument existed.
  test("the queries gh label list and gh org list send", async () => {
    const context = await fixture();
    const bucket = context.deps.store.repo("acme/widgets");
    await bucket.labels.put(
      { id: "bug", version: 1, name: "bug", color: "ededed", description: "" },
      0,
    );
    await bucket.labels.put(
      { id: "chore", version: 1, name: "chore", color: "ededed", description: "" },
      0,
    );

    // An empty query means every label, which is what gh sends when no filter is typed.
    const all = await run(
      `{ repository(owner: "acme", name: "widgets") { labels(first: 30, query: "") { totalCount } } }`,
      context,
    );
    expect(all.repository.labels.totalCount).toBe(2);

    const filtered = await run(
      `{ repository(owner: "acme", name: "widgets") { labels(first: 30, query: "bu") { nodes { name } } } }`,
      context,
    );
    expect(filtered.repository.labels.nodes).toEqual([{ name: "bug" }]);

    const orgs = await run(
      `{ user(login: "octocat") {
        login organizations(first: 10) { nodes { login } totalCount }
      } }`,
      context,
    );
    expect(orgs.user.login).toBe("octocat");
    expect(orgs.user.organizations.nodes.map((node: { login: string }) => node.login)).toContain(
      "acme",
    );
  });

  test("gh issue status filters states inside filterBy", async () => {
    const context = await fixture();
    const bucket = context.deps.store.repo("acme/widgets");
    await bucket.issues.put(
      {
        id: "open-1",
        version: 1,
        number: 1,
        title: "Open one",
        body: "mentions @octocat",
        state: "open",
        locked: false,
        author: { sub: "user-2", login: "hubot" },
        assignees: [],
        labels: [],
        commentCount: 0,
        createdAt: NOW,
        updatedAt: NOW,
      },
      0,
    );

    const mentioned = await run(
      `{ repository(owner: "acme", name: "widgets") {
        issues(filterBy: {mentioned: "octocat", states: OPEN}, first: 10) { totalCount }
      } }`,
      context,
    );
    expect(mentioned.repository.issues.totalCount).toBe(1);

    const closedOnly = await run(
      `{ repository(owner: "acme", name: "widgets") {
        issues(filterBy: {states: CLOSED}, first: 10) { totalCount }
      } }`,
      context,
    );
    expect(closedOnly.repository.issues.totalCount).toBe(0);
  });
});

/**
 * `mergeable`, `mergeStateStatus` and `reviewDecision`, which `gh pr view` and `gh pr
 * status` print.
 *
 * The three are answered from the one merge gate (`mergeability`, D41) plus `IsAncestor`,
 * so a test here is also a test that GraphQL and REST cannot disagree about why a pull may
 * merge, or about what its reviews decided.
 */
describe("pull request merge state", () => {
  const MERGE_STATE = `query {
    repository(owner: "acme", name: "widgets") {
      pullRequest(number: 7) { mergeable mergeStateStatus reviewDecision }
    }
  }`;

  async function mergeState(context: Awaited<ReturnType<typeof fixture>>) {
    return (await run(MERGE_STATE, context)).repository.pullRequest;
  }

  test("an up-to-date pull with its approvals is MERGEABLE and CLEAN", async () => {
    const context = await fixture();
    expect(await mergeState(context)).toEqual({
      mergeable: "MERGEABLE",
      mergeStateStatus: "CLEAN",
      reviewDecision: "APPROVED",
    });
  });

  test("a head that does not contain the base tip is BEHIND, and its mergeability is not guessed", async () => {
    // The eventual update happens in the contributor's git, so whether it conflicts is not a
    // question this forge can answer. `CONFLICTING`/`DIRTY` would be that guess: Enroute's
    // `DiffCommit` is a two-tree diff that "holds no opinion about how they are related", and
    // D21's merge replays the head's tree rather than running a three-way merge. A conflicted
    // pull therefore cannot be expressed in this fake — nothing in Korrekt computes conflicts
    // — and the pair below is what every behind pull answers.
    const context = await fixture({ ancestor: false });
    expect(await mergeState(context)).toEqual({
      mergeable: "UNKNOWN",
      mergeStateStatus: "BEHIND",
      reviewDecision: "APPROVED",
    });
  });

  test("short approvals are BLOCKED while the merge itself stays MERGEABLE", async () => {
    const context = await fixture();
    // An approval on an older commit is stale under `dismissStale`, so the rule needs one.
    const reviews = context.deps.store.repo("acme/widgets").reviews;
    const review = (await reviews.get("review-1"))!;
    await reviews.put(
      { ...review, version: review.version + 1, commitId: "f".repeat(40) },
      review.version,
    );
    expect(await mergeState(context)).toEqual({
      mergeable: "MERGEABLE",
      mergeStateStatus: "BLOCKED",
      reviewDecision: "REVIEW_REQUIRED",
    });
  });

  test("a draft is DRAFT whatever else is true of it", async () => {
    const context = await fixture();
    const pulls = context.deps.store.repo("acme/widgets").pulls;
    const pull = (await pulls.get("7"))!;
    await pulls.put({ ...pull, version: pull.version + 1, draft: true }, pull.version);
    expect(await mergeState(context)).toEqual({
      mergeable: "MERGEABLE",
      mergeStateStatus: "DRAFT",
      reviewDecision: "APPROVED",
    });
  });

  test("a failing required check is UNSTABLE, and a silent one blocks", async () => {
    const context = await fixture();
    const bucket = context.deps.store.repo("acme/widgets");
    const rule = (await bucket.protections.get("refs/heads/main"))!;
    await bucket.protections.put(
      { ...rule, version: rule.version + 1, requiredStatusChecks: ["build"] },
      rule.version,
    );

    // D38: a required check with no result is a failure, not a pass, so silence blocks.
    expect(await mergeState(context)).toEqual({
      mergeable: "MERGEABLE",
      mergeStateStatus: "BLOCKED",
      reviewDecision: "APPROVED",
    });

    await bucket.checkRuns.put(
      {
        id: "run-1",
        version: 1,
        name: "build",
        headSha: HEAD,
        status: "completed",
        conclusion: "failure",
        startedAt: NOW,
      },
      0,
    );
    expect(await mergeState(context)).toEqual({
      mergeable: "MERGEABLE",
      mergeStateStatus: "UNSTABLE",
      reviewDecision: "APPROVED",
    });
  });

  test("a request for changes is CHANGES_REQUESTED and blocks the merge", async () => {
    const context = await fixture();
    const reviews = context.deps.store.repo("acme/widgets").reviews;
    const review = (await reviews.get("review-1"))!;
    await reviews.put(
      { ...review, version: review.version + 1, state: "changes_requested" },
      review.version,
    );
    expect(await mergeState(context)).toEqual({
      mergeable: "MERGEABLE",
      mergeStateStatus: "BLOCKED",
      reviewDecision: "CHANGES_REQUESTED",
    });
  });

  test("a dismissed review is DISMISSED and no longer holds the pull", async () => {
    const context = await fixture();
    const reviews = context.deps.store.repo("acme/widgets").reviews;
    const review = (await reviews.get("review-1"))!;
    await reviews.put(
      {
        ...review,
        version: review.version + 1,
        state: "changes_requested",
        dismissedAt: NOW,
        dismissedBy: { sub: "user-1", login: "octocat" },
        dismissalMessage: "fixed",
      },
      review.version,
    );
    expect(await mergeState(context)).toEqual({
      mergeable: "MERGEABLE",
      mergeStateStatus: "BLOCKED",
      reviewDecision: "REVIEW_REQUIRED",
    });
  });

  test("a closed pull has no merge state", async () => {
    const context = await fixture();
    const pulls = context.deps.store.repo("acme/widgets").pulls;
    const pull = (await pulls.get("7"))!;
    await pulls.put({ ...pull, version: pull.version + 1, state: "closed" }, pull.version);
    expect(await mergeState(context)).toEqual({
      mergeable: "UNKNOWN",
      mergeStateStatus: "UNKNOWN",
      reviewDecision: null,
    });
  });

  test("a list row answers from the record and pays for no substrate read", async () => {
    const context = await fixture();
    const pulls = context.deps.store.repo("acme/widgets").pulls;
    const pull = (await pulls.get("7"))!;
    await pulls.put({ ...pull, version: pull.version + 1, draft: true }, pull.version);

    const data = await run(
      `query {
        repository(owner: "acme", name: "widgets") {
          pullRequests(first: 10) { nodes { number isDraft mergeable mergeStateStatus } }
        }
      }`,
      context,
    );
    // A draft is on the record; the rest would cost `ListRefs` + `IsAncestor` per row, so a
    // list leaves them `UNKNOWN` and the single-pull resolver fills them in.
    expect(data.repository.pullRequests.nodes[0]).toEqual({
      number: 7,
      isDraft: true,
      mergeable: "UNKNOWN",
      mergeStateStatus: "DRAFT",
    });
    expect(context.calls.isAncestor).toBe(0);
  });

  test("REST keeps its own vocabulary for the same pull", async () => {
    const context = await fixture({ ancestor: false });
    const response = await context.app.request("/api/v3/repos/acme/widgets/pulls/7", {
      headers: { authorization: `Bearer ${context.token}` },
    });
    expect(response.status).toBe(200);
    const json = (await response.json()) as { mergeable: boolean; mergeable_state: string };
    // REST says "may it merge now", which a behind head cannot; GraphQL says "is there a
    // conflict", which the substrate cannot know. The reason lives in one gate, so the two
    // never disagree about why.
    expect(json.mergeable).toBe(false);
    expect(json.mergeable_state).toBe("blocked");
    expect(await mergeState(context)).toEqual({
      mergeable: "UNKNOWN",
      mergeStateStatus: "BEHIND",
      reviewDecision: "APPROVED",
    });
  });
});

describe("git objects and permissions", () => {
  const REPO = `repository(owner: "acme", name: "widgets")`;

  /** A fake that answers `ListCommits` from a fixed table, one entry per object id. */
  function serveCommits(
    context: Awaited<ReturnType<typeof fixture>>,
    commits: Array<ReturnType<typeof commitOf>>,
  ): void {
    const byId = new Map(commits.map((commit) => [commit.id, commit]));
    const enroute = context.deps.enroute as unknown as {
      listCommits: (key: string, commitId: string) => Promise<unknown>;
    };
    enroute.listCommits = async (_key: string, commitId: string) => ({
      commits: byId.has(commitId) ? [byId.get(commitId)] : [],
      nextPageToken: "",
    });
  }

  test("an administrator reads ADMIN, a writer WRITE and a reader READ", async () => {
    const context = await fixture();
    const query = `{ ${REPO} { viewerPermission viewerCanAdminister } }`;

    // D36's evaluator, the one REST's `permissions` object reads: the two surfaces may not
    // answer this differently, and reporting write as ADMIN is what the defect was.
    const admin = await run(query, context, { ...context.claims, groups: ["korrekt:acme:admin"] });
    expect(admin.repository).toEqual({ viewerPermission: "ADMIN", viewerCanAdminister: true });

    const writer = await run(query, context);
    expect(writer.repository).toEqual({ viewerPermission: "WRITE", viewerCanAdminister: false });

    const reader = await run(query, context, { ...context.claims, groups: ["korrekt:acme:read"] });
    expect(reader.repository).toEqual({ viewerPermission: "READ", viewerCanAdminister: false });
  });

  test("the merge flags describe what this forge does", async () => {
    const context = await fixture();
    // `gh repo view --json` asks all four. Squash is the only merge this substrate can
    // produce (0020), and a merge never deletes the head branch, so those are the answers.
    const answer = await run(
      `{ ${REPO} { squashMergeAllowed mergeCommitAllowed rebaseMergeAllowed deleteBranchOnMerge } }`,
      context,
    );
    expect(answer.repository).toEqual({
      squashMergeAllowed: true,
      mergeCommitAllowed: false,
      rebaseMergeAllowed: false,
      deleteBranchOnMerge: false,
    });
  });

  test("REST and GraphQL agree about who may administer", async () => {
    const context = await fixture();
    const adminClaims = { ...context.claims, groups: ["korrekt:acme:admin"] };
    const adminToken = mintToken(
      {
        sub: "user-1",
        login: "octocat",
        groups: ["korrekt:acme:admin"],
        exp: NOW + 3600,
        iat: NOW,
        jti: "j-admin",
      },
      "secret",
    );
    const response = await context.app.request("/api/v3/repos/acme/widgets", {
      headers: { authorization: `Bearer ${adminToken}` },
    });
    expect(response.status).toBe(200);
    const json = (await response.json()) as { permissions: { admin: boolean; push: boolean } };
    const graph = await run(
      `{ ${REPO} { viewerPermission viewerCanAdminister } }`,
      context,
      adminClaims,
    );
    expect(json.permissions.admin).toBe(graph.repository.viewerCanAdminister);
    // `push` is write, and write is implied by ADMIN: the ladder is one evaluator, not two.
    expect(json.permissions.push).toBe(graph.repository.viewerPermission !== "READ");
    expect(graph.repository.viewerPermission).toBe("ADMIN");
  });

  test("defaultBranchRef resolves the branch tip, and null for an unborn branch", async () => {
    const context = await fixture();
    serveCommits(context, [commitOf(BASE, "Seed the repository", { body: "why it exists" })]);

    const data = await run(
      `{ ${REPO} { defaultBranchRef { name target { ... on Commit {
        oid messageHeadline messageBody committedDate
      } } } } }`,
      context,
    );
    expect(data.repository.defaultBranchRef).toEqual({
      name: "main",
      target: {
        oid: BASE,
        messageHeadline: "Seed the repository",
        messageBody: "why it exists",
        committedDate: new Date(NOW * 1000).toISOString(),
      },
    });

    const unborn = await fixture();
    const enroute = unborn.deps.enroute as unknown as { listRefs: () => Promise<unknown> };
    enroute.listRefs = async () => ({ refs: [], defaultBranch: "refs/heads/main" });
    const empty = await run(`{ ${REPO} { defaultBranchRef { name target { oid } } } }`, unborn);
    // The branch is named, but there is no commit to name: a Commit whose message was never
    // read is exactly what the non-nullable field cannot hold.
    expect(empty.repository.defaultBranchRef).toEqual({ name: "main", target: null });
  });

  test("object resolves branches, HEAD, full ids and ^{tree}, and null for the rest", async () => {
    const context = await fixture();
    serveCommits(context, [commitOf(BASE, "Seed the repository")]);
    const enroute = context.deps.enroute as unknown as {
      listTree: () => Promise<unknown>;
    };
    enroute.listTree = async () => ({
      entries: [
        { path: "src", kind: "tree" as const, objectId: "a".repeat(40) },
        { path: "README.md", kind: "blob" as const, objectId: "b".repeat(40) },
        { path: "src/hook.ts", kind: "blob" as const, objectId: "c".repeat(40) },
      ],
      truncated: false,
    });

    const data = await run(
      `query {
        ${REPO} {
          branch: object(expression: "main") { ... on Commit { oid message } }
          qualified: object(expression: "refs/heads/main") { ... on Commit { oid } }
          head: object(expression: "HEAD") { ... on Commit { oid } }
          full: object(expression: "${BASE}") { ... on Commit { oid } }
          tree: object(expression: "main^{tree}") { ... on Tree { oid entries { name type oid } } }
          missing: object(expression: "no-such-branch") { oid }
          shortId: object(expression: "1111111") { oid }
        }
      }`,
      context,
    );
    expect(data.repository.branch).toEqual({ oid: BASE, message: "Seed the repository" });
    expect(data.repository.qualified.oid).toBe(BASE);
    expect(data.repository.head.oid).toBe(BASE);
    expect(data.repository.full.oid).toBe(BASE);
    // `ListTree` names every path under the tree from its root, so `entries` is one level.
    expect(data.repository.tree).toEqual({
      oid: TREE,
      entries: [
        { name: "src", type: "tree", oid: "a".repeat(40) },
        { name: "README.md", type: "blob", oid: "b".repeat(40) },
      ],
    });
    expect(data.repository.missing).toBeNull();
    // Enroute has no `rev-parse`, so an abbreviated id cannot be resolved without scanning
    // every ref; null says "not known here" instead of a guess.
    expect(data.repository.shortId).toBeNull();
  });

  test("changed files carry the change kind and the numbers REST reports", async () => {
    const context = await fixture();
    const added = "d".repeat(40);
    const removed = "e".repeat(40);
    const before = "f".repeat(40);
    const after = "9".repeat(40);
    const enroute = context.deps.enroute as unknown as {
      findMergeBases: () => Promise<unknown>;
      diffCommit: () => Promise<unknown>;
      getObject: (key: string, objectId: string) => Promise<unknown>;
    };
    enroute.findMergeBases = async () => ({ baseCommitIds: [BASE], exhausted: false });
    enroute.diffCommit = async () => ({
      changes: [
        { path: "src/hook-retry.ts", newObjectId: added },
        { path: "probe.txt", oldObjectId: removed },
        { path: "README.md", oldObjectId: before, newObjectId: after },
      ],
      truncated: false,
    });
    const texts: Record<string, string> = {
      [added]: "export const retry = 1;\nexport const once = 2;\n",
      [removed]: "one\ntwo\n",
      [before]: "title\n",
      [after]: "title\n\nbody\n",
    };
    enroute.getObject = async (_key: string, objectId: string) => {
      const data = new TextEncoder().encode(texts[objectId] ?? "");
      return { header: { kind: "blob" as const, size: data.length }, data };
    };

    const data = await run(
      `{ ${REPO} { pullRequest(number: 7) { files(first: 5) {
        totalCount nodes { path changeType additions deletions changes }
      } } } }`,
      context,
    );
    expect(data.repository.pullRequest.files).toEqual({
      totalCount: 3,
      nodes: [
        {
          path: "src/hook-retry.ts",
          changeType: "ADDED",
          additions: 2,
          deletions: 0,
          changes: 2,
        },
        { path: "probe.txt", changeType: "DELETED", additions: 0, deletions: 2, changes: 2 },
        { path: "README.md", changeType: "MODIFIED", additions: 2, deletions: 0, changes: 2 },
      ],
    });

    // The REST route counts with the same renderer, so the two must not drift (0008).
    const response = await context.app.request("/api/v3/repos/acme/widgets/pulls/7/files", {
      headers: { authorization: `Bearer ${context.token}` },
    });
    expect(response.status).toBe(200);
    const files = (await response.json()) as Array<{
      filename: string;
      additions: number;
      deletions: number;
      changes: number;
      status: string;
    }>;
    expect(
      files.map((file) => [file.filename, file.additions, file.deletions, file.changes]),
    ).toEqual(
      data.repository.pullRequest.files.nodes.map(
        (file: { path: string; additions: number; deletions: number; changes: number }) => [
          file.path,
          file.additions,
          file.deletions,
          file.changes,
        ],
      ),
    );
    expect(files.map((file) => file.status)).toEqual(["added", "removed", "modified"]);
  });

  test("commits walks the real history and stops at the merge base", async () => {
    const context = await fixture();
    const enroute = context.deps.enroute as unknown as {
      findMergeBases: () => Promise<unknown>;
      listCommits: (key: string, sha: string, options: { pageToken: string }) => Promise<unknown>;
    };
    enroute.findMergeBases = async () => ({ baseCommitIds: [BASE], exhausted: false });
    // Two pages, the second of which reaches the merge base: the walk must stop there and
    // must not count the base commit as one of the pull's own.
    enroute.listCommits = async (_key, sha, options) => {
      if (sha !== HEAD) return { commits: [commitOf(sha, "elsewhere")], nextPageToken: "" };
      return options.pageToken === "p2"
        ? { commits: [commitOf(BASE, "base")], nextPageToken: "" }
        : {
            commits: [
              commitOf(HEAD, "head", { body: "why", parents: [MID] }),
              commitOf(MID, "mid"),
            ],
            nextPageToken: "p2",
          };
    };

    const data = await run(
      `{ ${REPO} { pullRequest(number: 7) {
        commits(first: 10) { totalCount nodes { commit {
          oid abbreviatedOid commitUrl message messageHeadline messageBody
          authoredDate committedDate
          author { name email user { login } }
          committer { name }
          tree { oid }
          repository { nameWithOwner }
          authors(first: 2) { totalCount nodes { name email } }
          parents(first: 1) { totalCount nodes { oid } }
        } } }
      } } }`,
      context,
    );
    const connection = data.repository.pullRequest.commits;
    expect(connection.totalCount).toBe(2);
    // Chronological, as GitHub orders `PullRequest.commits`: `gh` asks for `last: 1` to
    // mean the head, and a head-first list made that query answer the oldest commit.
    expect(connection.nodes.map((node: any) => node.commit.oid)).toEqual([MID, HEAD]);
    expect(connection.nodes[1].commit).toEqual({
      oid: HEAD,
      abbreviatedOid: HEAD.slice(0, 7),
      commitUrl: `http://github.localhost/acme/widgets/commit/${HEAD}`,
      message: "head\n\nwhy",
      messageHeadline: "head",
      messageBody: "why",
      authoredDate: new Date(NOW * 1000).toISOString(),
      committedDate: new Date(NOW * 1000).toISOString(),
      author: { name: "Octocat", email: "octocat@example.com", user: { login: "octocat" } },
      committer: { name: "Octocat" },
      tree: { oid: TREE },
      repository: { nameWithOwner: "acme/widgets" },
      authors: {
        totalCount: 1,
        nodes: [{ name: "Octocat", email: "octocat@example.com" }],
      },
      parents: { totalCount: 1, nodes: [{ oid: MID }] },
    });

    // `first` and `last` page the walk; `totalCount` stays the whole of it.
    const first = await run(
      `{ ${REPO} { pullRequest(number: 7) { commits(first: 1) { totalCount nodes { commit { oid } } } } } }`,
      context,
    );
    expect(first.repository.pullRequest.commits.totalCount).toBe(2);
    expect(first.repository.pullRequest.commits.nodes.map((n: any) => n.commit.oid)).toEqual([MID]);

    const last = await run(
      `{ ${REPO} { pullRequest(number: 7) { commits(last: 1) { totalCount nodes { commit { oid } } } } } }`,
      context,
    );
    expect(last.repository.pullRequest.commits.totalCount).toBe(2);
    expect(last.repository.pullRequest.commits.nodes.map((n: any) => n.commit.oid)).toEqual([HEAD]);
  });

  test("a measured count answers totalCount, and the nodes walk only as far as asked", async () => {
    const context = await fixture();
    const pulls = context.deps.store.repo("acme/widgets").pulls;
    const stored = await pulls.get("7");
    if (!stored) throw new Error("fixture pull missing");
    await pulls.put(
      {
        ...stored,
        version: stored.version + 1,
        stats: {
          headSha: HEAD,
          baseSha: BASE,
          additions: 0,
          deletions: 0,
          changedFiles: 0,
          commits: 2,
        },
      },
      stored.version,
    );

    let pages = 0;
    (context.deps.enroute as unknown as { listCommits: unknown }).listCommits = async () => {
      pages++;
      return { commits: [commitOf(HEAD, "head"), commitOf(MID, "mid")], nextPageToken: "" };
    };

    // Asked for nothing but the count, the resolver reads no commit: the record has it.
    const counted = await run(
      `{ ${REPO} { pullRequest(number: 7) { commits { totalCount } } } }`,
      context,
    );
    expect(counted.repository.pullRequest.commits.totalCount).toBe(2);
    expect(pages).toBe(0);

    // `last: 1` is the newest commit, and the walk stops after it rather than reading the
    // whole history: the count is already known.
    const last = await run(
      `{ ${REPO} { pullRequest(number: 7) { commits(last: 1) { totalCount nodes { commit { oid } } } } } }`,
      context,
    );
    expect(last.repository.pullRequest.commits).toEqual({
      totalCount: 2,
      nodes: [{ commit: { oid: HEAD } }],
    });
    expect(pages).toBe(1);
  });

  test("a head in another repository answers no commits and no files, not a fake one", async () => {
    const context = await fixture();
    const pulls = context.deps.store.repo("acme/widgets").pulls;
    const pull = (await pulls.get("7"))!;
    await pulls.put(
      { ...pull, version: pull.version + 1, headRepo: "other/widgets" },
      pull.version,
    );

    // Neither walk may start: the objects belong to a repository this one cannot read.
    let listed = 0;
    const enroute = context.deps.enroute as unknown as {
      listCommits: () => Promise<unknown>;
      diffCommit: () => Promise<unknown>;
    };
    enroute.listCommits = async () => {
      listed++;
      return { commits: [commitOf(HEAD, "not ours")], nextPageToken: "" };
    };
    enroute.diffCommit = async () => {
      listed++;
      return { changes: [{ path: "theirs.ts", newObjectId: "8".repeat(40) }], truncated: false };
    };

    const data = await run(
      `{ ${REPO} { pullRequest(number: 7) {
        commits(first: 10) { totalCount nodes { commit { oid } } }
        files(first: 10) { totalCount nodes { path additions } }
      } } }`,
      context,
    );
    expect(data.repository.pullRequest.commits).toEqual({ totalCount: 0, nodes: [] });
    expect(data.repository.pullRequest.files).toEqual({ totalCount: 0, nodes: [] });
    expect(listed).toBe(0);
  });

  test("a merge commit and a review's commit carry their real message", async () => {
    const context = await fixture();
    serveCommits(context, [commitOf(MID, "Merge pull request #7", { body: "squashed" })]);
    const pulls = context.deps.store.repo("acme/widgets").pulls;
    const pull = (await pulls.get("7"))!;
    await pulls.put(
      {
        ...pull,
        version: pull.version + 1,
        state: "merged",
        mergedAt: NOW,
        mergeCommit: MID,
      },
      pull.version,
    );

    const data = await run(
      `{ ${REPO} { pullRequest(number: 7) {
        mergeCommit { oid message messageHeadline messageBody }
        reviews(first: 5) { nodes { state commit { oid message } } }
      } } }`,
      context,
    );
    expect(data.repository.pullRequest.mergeCommit).toEqual({
      oid: MID,
      message: "Merge pull request #7\n\nsquashed",
      messageHeadline: "Merge pull request #7",
      messageBody: "squashed",
    });
    // The review was written against HEAD, which the fake does not serve: the commit field
    // answers null rather than a Commit with no message.
    expect(data.repository.pullRequest.reviews.nodes[0].commit).toBeNull();
  });
});

describe("reaction groups (0081)", () => {
  // 7 is a pull in this fixture, so the issue half gets its own number.
  const ISSUE_QUERY = `query {
    repository(owner: "acme", name: "widgets") {
      issue(number: 11) { reactionGroups { content users { totalCount } } }
    }
  }`;
  const PULL_QUERY = `query {
    repository(owner: "acme", name: "widgets") {
      pullRequest(number: 7) { reactionGroups { content users { totalCount } } }
    }
  }`;

  async function withIssue(context: Awaited<ReturnType<typeof fixture>>) {
    await context.deps.store.repo("acme/widgets").issues.put(
      {
        id: "11",
        version: 1,
        number: 11,
        title: "Reactions",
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
  }

  test("an issue answers the counts somebody chose, and nothing else", async () => {
    const context = await fixture();
    await withIssue(context);
    const repo = context.deps.store.repo("acme/widgets");
    for (const [login, content] of [
      ["alice", "+1"],
      ["bob", "+1"],
      ["bob", "heart"],
    ] as const) {
      await repo.reactions.put(
        {
          id: `issue:11:${login}:${content}`,
          version: 1,
          subjectKind: "issue",
          subjectNumber: 11,
          login,
          content,
          createdAt: NOW,
        },
        0,
      );
    }

    const data = await run(ISSUE_QUERY, context);
    const groups = data.repository.issue.reactionGroups as Array<{
      content: string;
      users: { totalCount: number };
    }>;
    expect(groups).toEqual([
      { content: "THUMBS_UP", users: { totalCount: 2 } },
      { content: "HEART", users: { totalCount: 1 } },
    ]);
    // The pull holds its own number, so it has none of these.
    expect((await run(PULL_QUERY, context)).repository.pullRequest.reactionGroups).toEqual([]);
  });

  test("a pull answers its own, and a subject nobody reacted to has none", async () => {
    const context = await fixture();
    await withIssue(context);
    expect((await run(ISSUE_QUERY, context)).repository.issue.reactionGroups).toEqual([]);
    expect((await run(PULL_QUERY, context)).repository.pullRequest.reactionGroups).toEqual([]);

    await context.deps.store.repo("acme/widgets").reactions.put(
      {
        id: "issue:7:carol:rocket",
        version: 1,
        subjectKind: "issue",
        subjectNumber: 7,
        login: "carol",
        content: "rocket",
        createdAt: NOW,
      },
      0,
    );
    expect((await run(PULL_QUERY, context)).repository.pullRequest.reactionGroups).toEqual([
      { content: "ROCKET", users: { totalCount: 1 } },
    ]);
  });
});
