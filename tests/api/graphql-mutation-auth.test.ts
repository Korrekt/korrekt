import { describe, expect, test } from "bun:test";

import { mintToken } from "../../src/enroute/hooks/token";
import { COMMIT, NOW, fixture, installCleanup, json } from "./fixtures";

installCleanup();

type App = Awaited<ReturnType<typeof fixture>>["app"];
type Request = Awaited<ReturnType<typeof fixture>>["request"];
type Store = Awaited<ReturnType<typeof fixture>>["store"];

interface Answer<T = Record<string, unknown>> {
  data?: T;
  errors?: Array<{ message: string }>;
}

const nodeId = (kind: string, rest: string): string =>
  new TextEncoder().encode(`${kind}${rest}`).toBase64();

/** A token is the whole identity here; the fixture's own `request` is the writer. */
function identity(app: App, login: string, groups: string[]): Request {
  const token = mintToken(
    {
      sub: `user-${login}`,
      login,
      name: login,
      email: `${login}@example.com`,
      groups,
      exp: NOW + 3600,
      iat: NOW,
      jti: `j-${login}`,
    },
    "test-secret",
  );
  return (path, init = {}) =>
    app.request(path, {
      ...init,
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        ...(init.headers as Record<string, string> | undefined),
      },
    });
}

async function gql<T = Record<string, unknown>>(
  request: Request,
  query: string,
  variables: Record<string, unknown> = {},
): Promise<Answer<T>> {
  const response = await request("/graphql", {
    method: "POST",
    body: JSON.stringify({ query, variables }),
  });
  return (await json(response)) as Answer<T>;
}

const refuse = (answer: Answer): void => {
  expect(answer.errors?.[0]?.message).toContain("write access");
};

async function openPull(store: Store, number = 1): Promise<string> {
  await store.repo("acme/widgets").pulls.put(
    {
      id: String(number),
      version: 1,
      number,
      title: "Change",
      body: "",
      state: "open",
      draft: true,
      author: { sub: "user-alice", login: "alice" },
      headRef: "feature",
      headSha: COMMIT,
      baseRef: "main",
      baseSha: COMMIT,
      createdAt: NOW,
      updatedAt: NOW,
    },
    0,
  );
  return nodeId("PullRequest", `acme/widgets#${number}`);
}

async function openIssue(request: Request): Promise<string> {
  const created = await request("/api/v3/repos/acme/widgets/issues", {
    method: "POST",
    body: JSON.stringify({ title: "Work" }),
  });
  const issue = await json<{ node_id: string }>(created);
  return issue.node_id;
}

describe("a reader cannot write through GraphQL (0005)", () => {
  test("updateIssue and closeIssue are refused, and the record is untouched", async () => {
    const { app, request } = await fixture();
    const reader = identity(app, "reader", ["korrekt:acme:read"]);
    const issueId = await openIssue(request);

    refuse(
      await gql(
        reader,
        "mutation($input: UpdateIssueInput!){updateIssue(input:$input){issue{number}}}",
        { input: { id: issueId, title: "Hijacked" } },
      ),
    );
    refuse(
      await gql(
        reader,
        "mutation($input: CloseIssueInput!){closeIssue(input:$input){issue{state}}}",
        {
          input: { issueId },
        },
      ),
    );
    refuse(
      await gql(
        reader,
        "mutation($input: AddCommentInput!){addComment(input:$input){commentEdge{node{body}}}}",
        { input: { subjectId: issueId, body: "Nope" } },
      ),
    );

    const stored = await json<{ title: string; state: string }>(
      await request("/api/v3/repos/acme/widgets/issues/1"),
    );
    expect(stored).toMatchObject({ title: "Work", state: "open" });
  });

  test("every pull request mutation that writes is refused, including the merge", async () => {
    const { app, store } = await fixture();
    const reader = identity(app, "reader", ["korrekt:acme:read"]);
    const pullRequestId = await openPull(store);

    refuse(
      await gql(
        reader,
        "mutation($input: UpdatePullRequestInput!){updatePullRequest(input:$input){pullRequest{number}}}",
        { input: { pullRequestId, title: "Hijacked" } },
      ),
    );
    refuse(
      await gql(
        reader,
        "mutation($input: ClosePullRequestInput!){closePullRequest(input:$input){pullRequest{state}}}",
        { input: { pullRequestId } },
      ),
    );
    refuse(
      await gql(
        reader,
        "mutation($input: MarkPullRequestReadyForReviewInput!){markPullRequestReadyForReview(input:$input){pullRequest{isDraft}}}",
        { input: { pullRequestId } },
      ),
    );
    refuse(
      await gql(
        reader,
        "mutation($input: ConvertPullRequestToDraftInput!){convertPullRequestToDraft(input:$input){pullRequest{isDraft}}}",
        { input: { pullRequestId } },
      ),
    );
    // The write gate runs before the merge machinery: a reader never reaches Enroute.
    refuse(
      await gql(
        reader,
        "mutation($input: MergePullRequestInput!){mergePullRequest(input:$input){pullRequest{state}}}",
        { input: { pullRequestId, mergeMethod: "SQUASH" } },
      ),
    );
    // A review can satisfy a requirement, so it takes the gate the REST route takes.
    refuse(
      await gql(
        reader,
        "mutation($input: AddPullRequestReviewInput!){addPullRequestReview(input:$input){pullRequestReview{state}}}",
        { input: { pullRequestId, event: "APPROVE", body: "LGTM" } },
      ),
    );
    refuse(
      await gql(
        reader,
        "mutation($input: AddPullRequestReviewCommentInput!){addPullRequestReviewComment(input:$input){comment{id}}}",
        { input: { pullRequestId, path: "src/a.ts", body: "Nope" } },
      ),
    );

    const stored = await store.repo("acme/widgets").pulls.get("1");
    expect(stored).toMatchObject({ title: "Change", state: "open", draft: true });
  });
});

describe("requestReviews", () => {
  test("records the people asked, and union adds rather than replaces", async () => {
    const { request, store } = await fixture();
    const pullRequestId = await openPull(store);

    const reviewers = async (union: boolean, userIds: string[]) =>
      gql(
        request,
        "mutation($input: RequestReviewsInput!){requestReviews(input:$input){pullRequest{number}}}",
        { input: { pullRequestId, userIds, union } },
      );
    const asked = async (): Promise<string[]> => {
      const body = await json<{ requested_reviewers: Array<{ login: string }> }>(
        await request("/api/v3/repos/acme/widgets/pulls/1"),
      );
      return body.requested_reviewers.map((user) => user.login);
    };

    expect((await reviewers(false, [nodeId("User", "hubot")])).errors).toBeUndefined();
    expect(await asked()).toEqual(["hubot"]);

    expect((await reviewers(true, [nodeId("User", "monalisa")])).errors).toBeUndefined();
    expect(await asked()).toEqual(["hubot", "monalisa"]);

    // Without `union`, the input is the complete set, so naming nobody clears it.
    expect((await reviewers(false, [])).errors).toBeUndefined();
    expect(await asked()).toEqual([]);
  });

  test("refuses a team that does not exist and keeps one that does", async () => {
    const { request, store } = await fixture();
    const pullRequestId = await openPull(store);

    const askTeam = (teamId: string) =>
      gql(
        request,
        "mutation($input: RequestReviewsInput!){requestReviews(input:$input){pullRequest{number}}}",
        { input: { pullRequestId, teamIds: [teamId] } },
      );

    const missing = await askTeam(nodeId("Team", "acme/ghosts"));
    expect(missing.errors?.[0]?.message).toContain("No team acme/ghosts exists");

    await store.teams.put(
      {
        id: "acme/security",
        version: 1,
        group: "acme",
        slug: "security",
        name: "Security",
        description: "",
        members: [],
        maintainers: [],
        repositories: [],
        createdAt: NOW,
        updatedAt: NOW,
      },
      0,
    );
    expect((await askTeam(nodeId("Team", "acme/security"))).errors).toBeUndefined();
    const stored = await store.repo("acme/widgets").pulls.get("1");
    expect(stored?.requestedTeams).toEqual(["acme/security"]);
  });
});
