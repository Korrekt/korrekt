import { describe, expect, test } from "bun:test";

import { mintToken } from "../../src/enroute/hooks/token";
import { COMMIT, NOW, fixture, installCleanup, json } from "./fixtures";

installCleanup();

/**
 * Review threads (0100) and multi-line anchors (0101).
 *
 * A thread is the comment that started it and the replies that name it — one level, so a
 * reply to a reply joins the same thread. Resolution is a fact on the root, written by a
 * patch to any comment in the thread.
 */

interface CommentJson {
  id: number;
  body: string;
  path: string;
  line?: number;
  side?: string;
  start_line?: number;
  start_side?: string;
  in_reply_to_id?: number;
  resolved: boolean;
  resolved_by?: { login: string } | null;
}

async function withPull() {
  const built = await fixture();
  await built.store.repo("acme/widgets").pulls.put(
    {
      id: "1",
      version: 1,
      number: 1,
      title: "Change",
      body: "",
      state: "open",
      draft: false,
      author: { sub: "user-1", login: "octocat" },
      headRef: "feature",
      headSha: COMMIT,
      baseRef: "main",
      baseSha: COMMIT,
      createdAt: NOW,
      updatedAt: NOW,
    },
    0,
  );
  const base = "/api/v3/repos/acme/widgets/pulls/1/comments";
  const post = async (body: Record<string, unknown>) =>
    await built.request(base, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ path: "src/hooks/reasons.ts", line: 9, ...body }),
    });
  const patch = async (id: number, body: Record<string, unknown>) =>
    await built.request(`/api/v3/repos/acme/widgets/pulls/comments/${id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  return { ...built, base, post, patch };
}

describe("a review thread is a conversation that closes (0100)", () => {
  test("a reply names its thread, and resolving the reply resolves the root", async () => {
    const { post, patch, base, request } = await withPull();

    const root = await json<CommentJson>(await post({ body: "This narrows the range." }));
    expect(root.resolved).toBe(false);

    const reply = await json<CommentJson>(await post({ body: "Agreed.", in_reply_to: root.id }));
    expect(reply.in_reply_to_id).toBe(root.id);
    // A reply sits where its thread sits: the anchor is the conversation's, not the
    // request's, so a client cannot anchor a reply to a line the thread never named.
    expect(reply.path).toBe(root.path);
    expect(reply.line).toBe(root.line);

    const resolved = await patch(reply.id, { resolved: true });
    expect(resolved.status).toBe(200);
    const answer = await json<CommentJson>(resolved);
    // The write landed on the root, and the reply reports the thread it belongs to — a
    // resolution is one fact, not one row per comment.
    expect(answer.id).toBe(root.id);
    expect(answer.resolved).toBe(true);
    expect(answer.resolved_by?.login).toBe("octocat");

    const listed = await json<CommentJson[]>(await request(base));
    expect(listed.find((row) => row.id === root.id)?.resolved).toBe(true);

    const reopened = await json<CommentJson>(await patch(root.id, { resolved: false }));
    expect(reopened.resolved).toBe(false);
  });

  test("a reply to a reply joins the same thread, so a thread is never a tree", async () => {
    const { post, request, base } = await withPull();
    const root = await json<CommentJson>(await post({ body: "First." }));
    const reply = await json<CommentJson>(await post({ body: "Second.", in_reply_to: root.id }));
    const nested = await json<CommentJson>(await post({ body: "Third.", in_reply_to: reply.id }));
    expect(nested.in_reply_to_id).toBe(root.id);

    const listed = await json<CommentJson[]>(await request(base));
    expect(listed).toHaveLength(3);
    expect(listed.filter((row) => row.in_reply_to_id === root.id)).toHaveLength(2);
  });

  test("a reply to a comment on another pull, or to nothing, is refused", async () => {
    const { post } = await withPull();
    const unknown = await post({ body: "Reply.", in_reply_to: 999_999 });
    expect(unknown.status).toBe(422);
    expect(((await json(unknown)) as { message: string }).message).toContain("in_reply_to");
  });

  test("resolving is a writer's act, and a reader is refused", async () => {
    const { post, request } = await withPull();
    const root = await json<CommentJson>(await post({ body: "A thread." }));
    const reader = mintToken(
      {
        sub: "user-2",
        login: "reader",
        groups: ["korrekt:acme:read"],
        exp: NOW + 3600,
        iat: NOW,
        jti: "j-thread-reader",
      },
      "test-secret",
    );
    const asReader = await request(`/api/v3/repos/acme/widgets/pulls/comments/${root.id}`, {
      method: "PATCH",
      headers: { authorization: `Bearer ${reader}`, "content-type": "application/json" },
      body: JSON.stringify({ resolved: true }),
    });
    expect(asReader.status).toBe(403);

    // Reading the thread is fine: a reader sees the conversation and its state.
    const listed = await request("/api/v3/repos/acme/widgets/pulls/1/comments", {
      headers: { authorization: `Bearer ${reader}` },
    });
    expect(listed.status).toBe(200);
  });

  test("resolved is required, and it is a boolean", async () => {
    const { post, patch } = await withPull();
    const root = await json<CommentJson>(await post({ body: "A thread." }));
    expect((await patch(root.id, { resolved: "yes" })).status).toBe(422);
    expect((await patch(root.id, {})).status).toBe(422);
  });

  test("each resolution is audited, in the write that made it", async () => {
    const { post, patch, store } = await withPull();
    const root = await json<CommentJson>(await post({ body: "A thread." }));
    await patch(root.id, { resolved: true });
    await patch(root.id, { resolved: false });

    expect((await json(await patch(root.id, { resolved: true }))).resolved).toBe(true);

    const audit = (await store.audit.list())
      .filter((row) => row.action === "review.thread")
      .map((row) => row.detail?.resolved);
    expect(audit).toEqual([true, false, true]);
  });
});

describe("a comment may name a range (0101)", () => {
  test("start_line and start_side are kept and answered", async () => {
    const { post } = await withPull();
    const comment = await json<CommentJson>(
      await post({
        body: "Both early returns.",
        line: 12,
        start_line: 9,
        start_side: "RIGHT",
        side: "RIGHT",
      }),
    );
    expect(comment.start_line).toBe(9);
    expect(comment.line).toBe(12);
    expect(comment.start_side).toBe("RIGHT");
  });

  test("a start after its end, or without an end, is refused", async () => {
    const { post } = await withPull();
    const backwards = await post({ body: "x", line: 9, start_line: 12 });
    expect(backwards.status).toBe(422);
    expect(((await json(backwards)) as { message: string }).message).toContain("after");

    const open = await post({ body: "x", line: undefined, start_line: 4 });
    expect(open.status).toBe(422);
    expect(((await json(open)) as { message: string }).message).toContain("end the range");
  });
});

describe("a comment tells the pull's people (0022)", () => {
  /** Somebody other than the pull's author, so "told" is a fact about the actor. */
  const dana = mintToken(
    {
      sub: "user-dana",
      login: "dana",
      groups: ["korrekt:acme:write"],
      exp: NOW + 3600,
      iat: NOW,
      jti: "j-dana",
    },
    "test-secret",
  );

  test("a reviewer's comment reaches the author, and a reply reaches the thread", async () => {
    const { request, base, store } = await withPull();
    const root = await json<CommentJson>(
      await request(base, {
        method: "POST",
        headers: { authorization: `Bearer ${dana}`, "content-type": "application/json" },
        body: JSON.stringify({ path: "src/hooks/reasons.ts", line: 9, body: "Why here?" }),
      }),
    );

    const told = (await store.notifications.list()).filter((row) => row.reason === "comment");
    expect(told.map((row) => row.login)).toEqual(["octocat"]);

    // A reply from the author is not told back to the author; it goes to the person whose
    // comment opened the thread, which is the conversation working as a conversation.
    await request(base, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        path: "src/hooks/reasons.ts",
        line: 9,
        body: "Because the reasons are ordered.",
        in_reply_to: root.id,
      }),
    });
    const replies = (await store.notifications.list()).filter((row) => row.reason === "comment");
    expect(replies.map((row) => row.login)).toEqual(["octocat", "dana"]);
  });
});
