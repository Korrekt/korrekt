import { describe, expect, test } from "bun:test";

import { COMMIT, FEATURE, fixture, installCleanup, json } from "./fixtures";
import { b64, gql, recordingWebhooks, repoNodeId, send, announcements } from "./parity-support";

installCleanup();

describe("an issue announces the same way from both tiers (0115)", () => {
  test("create, close and comment notify and emit identically", async () => {
    // REST.
    const restHooks = recordingWebhooks();
    const rest = await fixture({ webhooks: restHooks.dispatcher });
    const created = await json<{ number: number }>(
      await send(rest.request, "/api/v3/repos/acme/widgets/issues", {
        title: "Work",
        body: "ping @hubot",
        assignees: ["hubot"],
      }),
    );
    await send(
      rest.request,
      `/api/v3/repos/acme/widgets/issues/${created.number}`,
      { state: "closed" },
      "PATCH",
    );
    await send(rest.request, `/api/v3/repos/acme/widgets/issues/${created.number}/comments`, {
      body: "Done",
    });
    const restFacts = await announcements(rest.store);

    // GraphQL.
    const gqlHooks = recordingWebhooks();
    const graph = await fixture({ webhooks: gqlHooks.dispatcher });
    const made = await gql(
      graph.request,
      "mutation($input: CreateIssueInput!){createIssue(input:$input){issue{id number}}}",
      {
        input: {
          repositoryId: repoNodeId,
          title: "Work",
          body: "ping @hubot",
          assigneeIds: [b64("Userhubot")],
        },
      },
    );
    const issueId = made.data.createIssue.issue.id as string;
    await gql(
      graph.request,
      "mutation($input: CloseIssueInput!){closeIssue(input:$input){issue{state}}}",
      { input: { issueId } },
    );
    await gql(
      graph.request,
      "mutation($input: AddCommentInput!){addComment(input:$input){commentEdge{node{body}}}}",
      { input: { subjectId: issueId, body: "Done" } },
    );
    const graphFacts = await announcements(graph.store);

    expect(graphFacts.notifications).toEqual(restFacts.notifications);
    expect(graphFacts.audits).toEqual(restFacts.audits);
    expect(gqlHooks.events).toEqual(restHooks.events);
    expect(gqlHooks.events.map((event) => `${event.event}/${event.action}`)).toEqual([
      "issues/opened",
      "issues/closed",
      "issue_comment/created",
    ]);
  });

  test("editing a pull request emits the same event as REST", async () => {
    const refs = { "refs/heads/feature": FEATURE };

    const restHooks = recordingWebhooks();
    const rest = await fixture({ refs, webhooks: restHooks.dispatcher });
    const opened = await json<{ number: number }>(
      await send(rest.request, "/api/v3/repos/acme/widgets/pulls", {
        title: "Change",
        head: "feature",
        base: "main",
      }),
    );
    await send(
      rest.request,
      `/api/v3/repos/acme/widgets/pulls/${opened.number}`,
      { title: "Renamed" },
      "PATCH",
    );
    const restFacts = await announcements(rest.store);

    const graphHooks = recordingWebhooks();
    const graph = await fixture({ refs, webhooks: graphHooks.dispatcher });
    const made = await gql(
      graph.request,
      "mutation($input: CreatePullRequestInput!){createPullRequest(input:$input){pullRequest{id}}}",
      {
        input: {
          repositoryId: repoNodeId,
          baseRefName: "main",
          headRefName: "feature",
          title: "Change",
        },
      },
    );
    await gql(
      graph.request,
      "mutation($input: UpdatePullRequestInput!){updatePullRequest(input:$input){pullRequest{title}}}",
      {
        input: {
          pullRequestId: made.data.createPullRequest.pullRequest.id as string,
          title: "Renamed",
        },
      },
    );
    const graphFacts = await announcements(graph.store);

    expect(graphHooks.events).toEqual(restHooks.events);
    expect(graphHooks.events.map((event) => `${event.event}/${event.action}`)).toEqual([
      "pull_request/opened",
      "pull_request/edited",
    ]);
    expect(graphFacts.notifications).toEqual(restFacts.notifications);
  });
});

describe("a pull request is refused the same way from both tiers (0115)", () => {
  test("a head with nothing the base lacks is refused, and nothing is written", async () => {
    const refs = { "refs/heads/feature": COMMIT };

    const rest = await fixture({ refs });
    const refused = await send(rest.request, "/api/v3/repos/acme/widgets/pulls", {
      title: "Empty",
      head: "feature",
      base: "main",
    });
    expect(refused.status).toBe(422);
    expect((await json(refused)).message).toBe(
      "The head branch has no commits the base branch lacks.",
    );

    const graph = await fixture({ refs });
    const answer = await gql(
      graph.request,
      "mutation($input: CreatePullRequestInput!){createPullRequest(input:$input){pullRequest{id}}}",
      {
        input: {
          repositoryId: repoNodeId,
          baseRefName: "main",
          headRefName: "feature",
          title: "Empty",
        },
      },
    );
    expect(answer.errors?.[0]?.message).toBe(
      "The head branch has no commits the base branch lacks.",
    );
    expect(await graph.store.repo("acme/widgets").pulls.list()).toEqual([]);
  });
});

describe("a pull request closes the same way from both tiers (0115)", () => {
  test("opening and closing emit the same webhook events", async () => {
    const refs = { "refs/heads/feature": FEATURE };

    const restHooks = recordingWebhooks();
    const rest = await fixture({ webhooks: restHooks.dispatcher, refs });
    const opened = await json<{ number: number }>(
      await send(rest.request, "/api/v3/repos/acme/widgets/pulls", {
        title: "Change",
        head: "feature",
        base: "main",
      }),
    );
    await send(
      rest.request,
      `/api/v3/repos/acme/widgets/pulls/${opened.number}`,
      { state: "closed" },
      "PATCH",
    );
    const restFacts = await announcements(rest.store);

    const gqlHooks = recordingWebhooks();
    const graph = await fixture({ webhooks: gqlHooks.dispatcher, refs });
    const made = await gql(
      graph.request,
      "mutation($input: CreatePullRequestInput!){createPullRequest(input:$input){pullRequest{id number}}}",
      {
        input: {
          repositoryId: repoNodeId,
          baseRefName: "main",
          headRefName: "feature",
          title: "Change",
        },
      },
    );
    const pullRequestId = made.data.createPullRequest.pullRequest.id as string;
    await gql(
      graph.request,
      "mutation($input: ClosePullRequestInput!){closePullRequest(input:$input){pullRequest{state}}}",
      { input: { pullRequestId } },
    );
    const graphFacts = await announcements(graph.store);

    expect(gqlHooks.events).toEqual(restHooks.events);
    expect(gqlHooks.events.map((event) => `${event.event}/${event.action}`)).toEqual([
      "pull_request/opened",
      "pull_request/closed",
    ]);
    expect(graphFacts.notifications).toEqual(restFacts.notifications);
  });
});
