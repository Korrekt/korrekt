import { describe, expect, test } from "bun:test";

import { NOW, fixture, run } from "./fixtures";

// The rest of this suite; the same name, split only to stay under the file budget.
describe("gh graphql coverage", () => {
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
});
