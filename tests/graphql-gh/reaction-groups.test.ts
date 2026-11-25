import { describe, expect, test } from "bun:test";

import { NOW, fixture, run } from "./fixtures";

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
