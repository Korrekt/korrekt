import { describe, expect, test } from "bun:test";

import { nodeId } from "../../src/api/v3/helpers";
import { NOW, fixture, run } from "./fixtures";

// The rest of this suite; the same name, split only to stay under the file budget.
describe("gh graphql coverage", () => {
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
});
