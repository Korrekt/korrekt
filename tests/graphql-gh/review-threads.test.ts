import { describe, expect, test } from "bun:test";

import { nodeId } from "../../src/api/v3/helpers";
import { NOW, fixture, run } from "./fixtures";
import { rest, seed, threads } from "./review-thread-capture";

/**
 * What the GitHub Pull Requests extension for VS Code sends for review conversations
 * (0100, 0101): the thread fragments and the four thread mutations, captured from the client
 * rather than guessed (see `review-thread-capture.ts`). The tests read the same threads back
 * over REST, because resolving one way and reading the other is the fact a second
 * implementation would break.
 */

const RESOLVE = `mutation resolveReviewThread($input: ResolveReviewThreadInput!) {
  resolveReviewThread(input: $input) { thread { id isResolved resolvedBy { login } } }
}`;

const UNRESOLVE = `mutation unresolveReviewThread($input: UnresolveReviewThreadInput!) {
  unresolveReviewThread(input: $input) { thread { id isResolved } }
}`;

const ADD_THREAD = `mutation addPullRequestReviewThread($input: AddPullRequestReviewThreadInput!) {
  addPullRequestReviewThread(input: $input) {
    thread { id isResolved comments(first: 1) { nodes { id body } } }
  }
}`;

const ADD_REPLY = `mutation addPullRequestReviewThreadReply($input: AddPullRequestReviewThreadReplyInput!) {
  addPullRequestReviewThreadReply(input: $input) { comment { id body } }
}`;

describe("a review thread is a conversation that closes (0100)", () => {
  test("the captured thread query reads the root, its replies and the controls", async () => {
    const context = await fixture();
    const root = await seed(context, {
      body: "This narrows the range. **Why?** <script>alert(1)</script>",
    });
    const reply = await seed(context, { body: "Agreed.", in_reply_to: root.id });

    const { nodes, pageInfo } = await threads(context);
    expect(nodes).toHaveLength(1);
    expect(pageInfo.hasNextPage).toBe(false);
    const thread = nodes[0];
    expect(thread).toMatchObject({
      isResolved: false,
      isOutdated: false,
      path: "src/hooks/reasons.ts",
      line: 9,
      startLine: null,
      diffSide: "RIGHT",
      viewerCanResolve: true,
      viewerCanUnresolve: false,
    });

    const [first, second] = thread.comments.nodes;
    // The comment id keeps the encoding REST already puts in `node_id`, so a client can
    // match the same comment across the two APIs.
    expect(first.id).toBe(root.node_id);
    // User content is escaped before the Markdown is rendered; the renderer is the one the
    // rest of the schema and the console use.
    expect(first.bodyHTML).toContain("<strong>Why?</strong>");
    expect(first.bodyHTML).toContain("&lt;script&gt;");
    expect(first.bodyHTML).not.toContain("<script>");
    expect(first.author.login).toBe("octocat");
    expect(first.author.avatarUrl).toBe("http://github.localhost/avatars/octocat");
    // The fragment asks no `line` on a comment — the thread carries the anchor — so the
    // answer is checked where it is asked (0101's range is a REST fact, read below).
    expect(second).toMatchObject({ path: "src/hooks/reasons.ts", position: null });
    expect(first).toMatchObject({
      // Not answered: a hunk needs the diff the comment was written against.
      diffHunk: "",
      state: "SUBMITTED",
      replyTo: null,
    });
    expect(second.body).toBe("Agreed.");
    // The fragment names the reply's parent by its database id, which is the same number
    // REST prints for that comment.
    expect(second.replyTo.databaseId).toBe(first.databaseId);
    // Both comments are in the thread, and a thread is one level, so the reply names the
    // root rather than the comment above it.
    expect(thread.comments.nodes).toHaveLength(2);
    expect(second.id).not.toBe(first.id);
    expect(reply.node_id).toBe(second.id);
  });

  test("resolving over GraphQL is the resolution REST reads, with the same audit record", async () => {
    const context = await fixture();
    await seed(context, { body: "A thread." });
    const threadId = (await threads(context)).nodes[0].id;

    const resolved = await run(RESOLVE, context, context.claims, { input: { threadId } });
    expect(resolved.resolveReviewThread.thread).toMatchObject({
      id: threadId,
      isResolved: true,
      resolvedBy: { login: "octocat" },
    });

    const listed = (await (await rest(context, "/7/comments")).json()) as Array<{
      resolved: boolean;
      resolved_by: { login: string } | null;
    }>;
    expect(listed[0]?.resolved).toBe(true);
    expect(listed[0]?.resolved_by?.login).toBe("octocat");

    const audit = (await context.deps.store.audit.list())
      .filter((row) => row.action === "review.thread")
      .map((row) => row.detail?.resolved);
    expect(audit).toEqual([true]);
  });

  test("unresolving clears the root, and both writes are audited in order", async () => {
    const context = await fixture();
    await seed(context, { body: "A thread." });
    const threadId = (await threads(context)).nodes[0].id;
    await run(RESOLVE, context, context.claims, { input: { threadId } });

    const reopened = await run(UNRESOLVE, context, context.claims, { input: { threadId } });
    expect(reopened.unresolveReviewThread.thread).toEqual({ id: threadId, isResolved: false });

    const listed = (await (await rest(context, "/7/comments")).json()) as Array<{
      resolved: boolean;
      resolved_by: unknown;
    }>;
    expect(listed[0]?.resolved).toBe(false);
    expect(listed[0]?.resolved_by).toBeNull();

    const audit = (await context.deps.store.audit.list())
      .filter((row) => row.action === "review.thread")
      .map((row) => row.detail?.resolved);
    expect(audit).toEqual([true, false]);
  });

  test("a thread added on a line is a comment with a range, as REST stores it (0101)", async () => {
    const context = await fixture();
    const pullId = nodeId("PullRequest", "acme/widgets#7");

    const added = await run(ADD_THREAD, context, context.claims, {
      input: {
        pullRequestId: pullId,
        path: "src/hooks/reasons.ts",
        body: "Both guards.",
        line: 12,
        side: "RIGHT",
        startLine: 9,
        startSide: "RIGHT",
      },
    });
    const thread = added.addPullRequestReviewThread.thread;
    expect(thread.isResolved).toBe(false);
    expect(thread.comments.nodes[0].body).toBe("Both guards.");

    const listed = (await (await rest(context, "/7/comments")).json()) as Array<{
      id: number;
      path: string;
      line: number;
      start_line: number;
      start_side: string;
    }>;
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({
      path: "src/hooks/reasons.ts",
      line: 12,
      start_line: 9,
      start_side: "RIGHT",
    });

    const read = await threads(context);
    expect(read.nodes[0]).toMatchObject({ line: 12, startLine: 9, diffSide: "RIGHT" });
  });

  test("a reply joins the thread the id names, and the thread grows by one", async () => {
    const context = await fixture();
    await seed(context, { body: "Why here?" });
    const threadId = (await threads(context)).nodes[0].id;

    const added = await run(ADD_REPLY, context, context.claims, {
      input: { pullRequestReviewThreadId: threadId, body: "Because the guard is early." },
    });
    expect(added.addPullRequestReviewThreadReply.comment.body).toBe("Because the guard is early.");

    const read = await threads(context);
    expect(read.nodes).toHaveLength(1);
    expect(read.nodes[0].comments.nodes.map((node: { body: string }) => node.body)).toEqual([
      "Why here?",
      "Because the guard is early.",
    ]);
    // The reply reads on the thread's anchor, and REST answers it as a reply to the root.
    expect(read.nodes[0].comments.nodes[1].path).toBe("src/hooks/reasons.ts");
    const listed = (await (await rest(context, "/7/comments")).json()) as Array<{
      id: number;
      in_reply_to_id?: number;
    }>;
    expect(listed[1]?.in_reply_to_id).toBe(listed[0]?.id);
  });

  test("a reader sees the thread without the controls, and cannot write it", async () => {
    const context = await fixture();
    await seed(context, { body: "A thread." });
    const threadId = (await threads(context)).nodes[0].id;
    const reader = {
      sub: "user-3",
      login: "reader",
      groups: ["korrekt:acme:read"],
      exp: NOW + 1000,
      iat: NOW,
    };

    const read = await threads(context, reader);
    expect(read.nodes[0]).toMatchObject({ viewerCanResolve: false, viewerCanUnresolve: false });
    // The delete control is the writer's rule, which a reader does not hold (0100).
    expect(read.nodes[0].comments.nodes[0].viewerCanDelete).toBe(false);

    const refused = (await run(RESOLVE, context, reader, { input: { threadId } }).catch(
      (error: Error) => error,
    )) as Error;
    expect(refused.message).toContain("write access");
  });
});
