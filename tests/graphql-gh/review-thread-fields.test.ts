import { describe, expect, test } from "bun:test";

import { NOW, fixture, run } from "./fixtures";
import { rest, seed, threads } from "./review-thread-capture";

/**
 * Every field the extension's ReviewThread and ReviewComment fragments ask for, answered
 * from the record or — where the record holds nothing — left empty on purpose. The stubs are
 * asserted, so a later change that starts answering one notices this file, and a stub that
 * silently becomes an invention fails here instead of fooling a client.
 */

const READER = {
  sub: "user-3",
  login: "reader",
  groups: ["korrekt:acme:read"],
  exp: NOW + 1000,
  iat: NOW,
};

type Context = Awaited<ReturnType<typeof fixture>>;

/** A review whose inline comment is part of the review, which is when a review is named. */
async function reviewWithComment(context: Context) {
  const response = await rest(context, "/7/reviews", {
    method: "POST",
    body: JSON.stringify({
      event: "COMMENT",
      body: "Reading.",
      comments: [{ path: "src/hooks/reasons.ts", line: 9, side: "RIGHT", body: "Both guards." }],
    }),
  });
  expect(response.status).toBe(201);
  const reviews = (await (await rest(context, "/7/reviews")).json()) as Array<{ id: number }>;
  return reviews[reviews.length - 1]?.id;
}

describe("the thread fragment's fields", () => {
  test("original lines are the anchor, and the subject is a line", async () => {
    const context = await fixture();
    await seed(context, { body: "One line." });
    await seed(context, { body: "A range.", line: 12, start_line: 9 });

    const { nodes } = await threads(context);
    // The anchor does not move (0100), so the original line is the line, on both threads.
    expect(nodes[0]).toMatchObject({
      line: 9,
      startLine: null,
      originalLine: 9,
      originalStartLine: null,
      subjectType: "LINE",
    });
    expect(nodes[1]).toMatchObject({
      line: 12,
      startLine: 9,
      originalLine: 12,
      originalStartLine: 9,
      subjectType: "LINE",
    });
  });

  test("a comment names the review it belongs to and the comment it replies to", async () => {
    const context = await fixture();
    const reviewId = await reviewWithComment(context);
    const root = (await threads(context)).nodes[0].comments.nodes[0];

    // The same number REST prints for that review, so a client can join the two reads.
    expect(root.pullRequestReview.databaseId).toBe(reviewId);
    const reply = await seed(context, { body: "Agreed.", in_reply_to: root.databaseId });
    const second = (await threads(context)).nodes[0].comments.nodes[1];
    expect(second.replyTo.databaseId).toBe(root.databaseId);
    // A comment posted on its own is in no review, and says so.
    expect(second.pullRequestReview).toBeNull();
    expect(reply.node_id).toBe(second.id);
  });

  test("the author is an Actor: the fragments' four spreads are the same account", async () => {
    const context = await fixture();
    await seed(context, { body: "Who said this?" });

    const { author } = (await threads(context)).nodes[0].comments.nodes[0];
    expect(author).toEqual({
      __typename: "User",
      // ...Node
      id: author.id,
      // ...Actor
      login: "octocat",
      avatarUrl: "http://github.localhost/avatars/octocat",
      url: "http://github.localhost/octocat",
      // ...User
      email: null,
      name: "octocat",
    });
  });

  test("an author that is an organisation answers the same fragments", async () => {
    const context = await fixture();
    // `acme` is in the viewer's write groups, which is how ownerObject tells the two
    // account types apart; the comment is not the viewer's, so it is not `isViewer`.
    await context.deps.store.repo("acme/widgets").reviewComments.put(
      {
        id: "org-comment",
        version: 1,
        pullNumber: 7,
        author: { sub: "org-1", login: "acme" },
        path: "src/hooks/reasons.ts",
        line: 9,
        side: "RIGHT",
        body: "From the organisation.",
        createdAt: NOW,
      },
      0,
    );

    const { author } = (await threads(context)).nodes[0].comments.nodes[0];
    expect(author).toMatchObject({
      __typename: "Organization",
      login: "acme",
      avatarUrl: "http://github.localhost/avatars/acme",
      url: "http://github.localhost/acme",
      name: "acme",
    });
  });

  test("a comment's controls are the routes that exist, and its reactions are none", async () => {
    const context = await fixture();
    await seed(context, { body: "A thread." });

    const comment = (await threads(context)).nodes[0].comments.nodes[0];
    expect(comment).toMatchObject({
      url: `http://github.localhost/api/v3/repos/acme/widgets/pulls/comments/${comment.databaseId}`,
      // Not answered: no route edits a comment body, and the PATCH route is resolution.
      viewerCanUpdate: false,
      // The writer's rule the DELETE route enforces (0100).
      viewerCanDelete: true,
      // A review comment is not a subject the reactions route addresses (0081).
      reactionGroups: [],
    });

    const reader = (await threads(context, READER)).nodes[0].comments.nodes[0];
    expect(reader).toMatchObject({ viewerCanUpdate: false, viewerCanDelete: false });
    expect(reader.reactionGroups).toEqual([]);
  });

  test("a position and a commit are not stored, so they are null rather than invented", async () => {
    const context = await fixture();
    // This comment belongs to a review, and the review's head is in the store: even then
    // the comment's own commit is not, so both are empty rather than borrowed.
    expect(await reviewWithComment(context)).toBeNumber();

    const comment = (await threads(context)).nodes[0].comments.nodes[0];
    expect(comment).toMatchObject({
      position: null,
      originalPosition: null,
      commit: null,
      originalCommit: null,
      // The hunk is not stored either, and it is what a position indexes into.
      diffHunk: "",
    });
  });

  test("both connections answer through edges, which is how the extension reads them", async () => {
    const context = await fixture();
    await seed(context, { body: "Through an edge." });

    // The extension's own `PullRequestComments` query selects `comments { edges { node } }`;
    // a connection without edges does not fail that field, it fails the whole document.
    const answered = await run(
      `query($owner: String!, $name: String!, $number: Int!) {
        repository(owner: $owner, name: $name) {
          pullRequest(number: $number) {
            reviewThreads(first: 10) {
              edges { cursor node { id } }
              nodes { id comments(first: 10) { edges { cursor node { id body } } } }
            }
          }
        }
      }`,
      context,
      context.claims,
      { owner: "acme", name: "widgets", number: 7 },
    );

    const connection = answered.repository.pullRequest.reviewThreads;
    expect(connection.edges).toHaveLength(1);
    expect(connection.edges[0].cursor).toBeString();
    // An edge's node is the same thread as the matching `nodes` entry, not a second read.
    expect(connection.edges[0].node.id).toBe(connection.nodes[0].id);
    expect(connection.nodes[0].comments.edges[0].node.body).toBe("Through an edge.");
  });
});
