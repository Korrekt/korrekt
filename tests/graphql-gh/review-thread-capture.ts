import { expect } from "bun:test";

import { fixture, run } from "./fixtures";

/**
 * The review-thread documents the GitHub Pull Requests extension for VS Code sends,
 * captured from `src/github/queriesShared.gql` rather than guessed at. Fragments are data,
 * so they are pasted as they are; `bun fmt` normalises the whitespace of a GraphQL template
 * literal, and the selection sets are the capture's. The query below is the extension's
 * read, spreading the same fragments.
 *
 * The enclosing `PullRequestComments` query also asks for `comments { edges { … } }`, which
 * this schema does not declare; the fragment text is the capture, and the seam that does not
 * validate is left out so the rest is exercised.
 */

export const REVIEW_THREAD_FRAGMENTS = /* GraphQL */ `
  fragment Node on Node {
    id
  }

  fragment Actor on Actor {
    # We don't want to reference Bot because it is not available on older GHE, so we use Actor instead as it gets us most of the way there.
    __typename
    login
    avatarUrl
    url
  }

  fragment User on User {
    __typename
    ...Actor
    email
    name
    ...Node
  }

  fragment Organization on Organization {
    __typename
    ...Actor
    email
    name
    ...Node
  }

  fragment Reactable on Reactable {
    reactionGroups {
      content
      viewerHasReacted
      reactors(first: 10) {
        nodes {
          ... on User {
            login
          }
          ... on Actor {
            login
          }
        }
        totalCount
      }
    }
  }

  fragment ReviewThread on PullRequestReviewThread {
    id
    isResolved
    viewerCanResolve
    viewerCanUnresolve
    path
    diffSide
    line
    startLine
    originalStartLine
    originalLine
    isOutdated
    subjectType
    comments(first: 100) {
      nodes {
        ...ReviewComment
      }
    }
  }

  fragment ReviewComment on PullRequestReviewComment {
    id
    databaseId
    url
    author {
      ...Actor
      ...Node
      ...User
      ...Organization
    }
    path
    originalPosition
    body
    bodyHTML
    diffHunk
    position
    state
    pullRequestReview {
      databaseId
    }
    commit {
      oid
    }
    replyTo {
      databaseId
    }
    createdAt
    originalCommit {
      oid
    }
    ...Reactable
    viewerCanUpdate
    viewerCanDelete
  }
`;

export const THREADS_QUERY = `
query PullRequestComments($owner: String!, $name: String!, $number: Int!, $first: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      reviewThreads(first: $first) {
        nodes {
          ...ReviewThread
        }
        pageInfo { hasNextPage endCursor }
      }
    }
  }
}
${REVIEW_THREAD_FRAGMENTS}`;

export const VARIABLES = { owner: "acme", name: "widgets", number: 7, first: 100 };
export const BASE = "/api/v3/repos/acme/widgets/pulls";

export type Context = Awaited<ReturnType<typeof fixture>>;

export async function rest(context: Context, path: string, init?: RequestInit) {
  return await context.app.request(`${BASE}${path}`, {
    ...init,
    headers: {
      authorization: `Bearer ${context.token}`,
      ...(init?.body ? { "content-type": "application/json" } : {}),
      ...init?.headers,
    },
  });
}

/** A comment through the REST route, which is how a real reviewer leaves one. */
export async function seed(context: Context, body: Record<string, unknown>) {
  const response = await rest(context, "/7/comments", {
    method: "POST",
    body: JSON.stringify({ path: "src/hooks/reasons.ts", line: 9, side: "RIGHT", ...body }),
  });
  expect(response.status).toBe(201);
  return (await response.json()) as { id: number; node_id: string };
}

export async function threads(context: Context, claims?: Record<string, unknown>) {
  return (await run(THREADS_QUERY, context, claims ?? context.claims, VARIABLES)).repository
    .pullRequest.reviewThreads;
}
