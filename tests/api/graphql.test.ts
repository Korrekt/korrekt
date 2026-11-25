import { describe, expect, test } from "bun:test";

import { fixture, installCleanup, json } from "./fixtures";

installCleanup();

describe("GraphQL", () => {
  test("answers the viewer query gh uses for auth status", async () => {
    const { request } = await fixture();
    const response = await request("/graphql", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ query: "query UserCurrent{viewer{login}}" }),
    });

    expect(response.status).toBe(200);
    expect(await json(response)).toEqual({ data: { viewer: { login: "octocat" } } });
  });

  test("names the scope a GraphQL query accepts, as the REST tier does", async () => {
    const { request } = await fixture();
    const response = await request("/graphql", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ query: "query UserCurrent{viewer{login}}" }),
    });
    expect(response.status).toBe(200);
    // `gh` prints this header when it explains a refusal; a GraphQL query is a repository
    // operation like any REST one, and the table that answers it is the same one.
    expect(response.headers.get("x-accepted-oauth-scopes")).toBe("repo");
  });

  test("answers repository and repositoryOwner, which gh repo list/view use", async () => {
    const { request } = await fixture();

    const view = await request("/graphql", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        query:
          "query RepositoryInfo($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { name owner { login } description } }",
        variables: { owner: "acme", name: "widgets" },
      }),
    });
    expect(await json(view)).toEqual({
      data: { repository: { name: "widgets", owner: { login: "acme" }, description: "Widgets" } },
    });

    const list = await request("/graphql", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        query:
          'query RepositoryList { repositoryOwner(login: "acme") { login repositories(first: 30) { nodes { nameWithOwner isPrivate } totalCount pageInfo { hasNextPage endCursor } } } }',
      }),
    });
    expect(await json(list)).toEqual({
      data: {
        repositoryOwner: {
          login: "acme",
          repositories: {
            nodes: [{ nameWithOwner: "acme/widgets", isPrivate: false }],
            totalCount: 1,
            pageInfo: { hasNextPage: false, endCursor: expect.any(String) },
          },
        },
      },
    });
  });
});

describe("GraphQL issues", () => {
  const repoNodeId = new TextEncoder().encode("Repositoryacme/widgets").toBase64();

  test("creates, lists, comments on and closes an issue", async () => {
    const { request } = await fixture();

    const created = await request("/graphql", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        query:
          "mutation Create($input: CreateIssueInput!) { createIssue(input: $input) { issue { id number title state } } }",
        variables: {
          input: { repositoryId: repoNodeId, title: "GraphQL issue", body: "Body" },
        },
      }),
    });
    const createdBody = await json<{
      data: { createIssue: { issue: { id: string; number: number; state: string } } };
    }>(created);
    expect(createdBody.data.createIssue.issue.number).toBe(1);
    expect(createdBody.data.createIssue.issue.state).toBe("OPEN");
    const issueId = createdBody.data.createIssue.issue.id;

    const list = await request("/graphql", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        query:
          "query($owner:String!,$repo:String!){repository(owner:$owner,name:$repo){hasIssuesEnabled issues(first:10,states:[OPEN]){totalCount nodes{number title state labels(first:10){totalCount} assignees(first:10){totalCount}} pageInfo{hasNextPage endCursor}}}}",
        variables: { owner: "acme", repo: "widgets" },
      }),
    });
    const listBody = await json<{
      data: {
        repository: {
          hasIssuesEnabled: boolean;
          issues: { totalCount: number; nodes: Array<{ number: number; title: string }> };
        };
      };
    }>(list);
    expect(listBody.data.repository.hasIssuesEnabled).toBe(true);
    expect(listBody.data.repository.issues.totalCount).toBe(1);
    expect(listBody.data.repository.issues.nodes[0]?.title).toBe("GraphQL issue");

    const comment = await request("/graphql", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        query:
          "mutation($input: AddCommentInput!){addComment(input:$input){commentEdge{node{id body author{login}}}}}",
        variables: { input: { subjectId: issueId, body: "A comment" } },
      }),
    });
    const commentBody = await json<{
      data: { addComment: { commentEdge: { node: { body: string; author: { login: string } } } } };
    }>(comment);
    expect(commentBody.data.addComment.commentEdge.node.body).toBe("A comment");
    expect(commentBody.data.addComment.commentEdge.node.author.login).toBe("octocat");

    const closed = await request("/graphql", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        query: "mutation($input: CloseIssueInput!){closeIssue(input:$input){issue{id state}}}",
        variables: { input: { issueId } },
      }),
    });
    const closedBody = await json<{ data: { closeIssue: { issue: { state: string } } } }>(closed);
    expect(closedBody.data.closeIssue.issue.state).toBe("CLOSED");
  });

  test("answers an issueOrPullRequest lookup with the comment fields gh view asks for", async () => {
    const { request } = await fixture();

    const created = await request("/graphql", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        query: "mutation($input: CreateIssueInput!){createIssue(input:$input){issue{id number}}}",
        variables: { input: { repositoryId: repoNodeId, title: "Lookup" } },
      }),
    });
    const issueId = (await json<{ data: { createIssue: { issue: { id: string } } } }>(created)).data
      .createIssue.issue.id;

    const view = await request("/graphql", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        query:
          "query($owner:String!,$repo:String!,$number:Int!){repository(owner:$owner,name:$repo){issue:issueOrPullRequest(number:$number){__typename ...on Issue{number title state id author{login} labels(first:100){nodes{name color} totalCount} assignees(first:100){nodes{login} totalCount} comments(last:1){nodes{body author{login}} totalCount}} ...on PullRequest{id number}}}}",
        variables: { owner: "acme", repo: "widgets", number: 1 },
      }),
    });
    const body = await json<{
      data: { repository: { issue: { __typename: string; number: number; title: string } } };
    }>(view);
    expect(body.data.repository.issue.__typename).toBe("Issue");
    expect(body.data.repository.issue.number).toBe(1);
    expect(issueId).toBeTruthy();
  });
});
