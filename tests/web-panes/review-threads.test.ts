import { describe, expect, test } from "bun:test";

import { anchorOf, commentThreads, type ReviewCommentJson } from "../../src/web/console";

/** A line comment as the API answers it, with the fields a test cares about. */
function comment(over: Partial<ReviewCommentJson> & { id: number }): ReviewCommentJson {
  return {
    body: "A comment.",
    path: "src/hooks/reasons.ts",
    created_at: "2023-11-14T22:13:20.000Z",
    user: { login: "bjorn" },
    resolved: false,
    ...over,
  };
}

const options = { base: "/acme/widgets", number: 7, next: "/acme/widgets/pulls?selected=7" };

describe("the conversation's line comments become threads (0100)", () => {
  test("an anchor names the line, or the range a comment spans (0101)", () => {
    expect(anchorOf(comment({ id: 1, line: 9 }))).toBe("src/hooks/reasons.ts:9");
    expect(anchorOf(comment({ id: 1, line: 12, start_line: 9 }))).toBe("src/hooks/reasons.ts:9-12");
    expect(anchorOf(comment({ id: 1 }))).toBe("src/hooks/reasons.ts");
  });

  test("replies hang under the comment that started the thread", () => {
    const items = commentThreads(
      [
        comment({ id: 1, body: "The range is wrong." }),
        comment({ id: 2, body: "Narrowed it.", in_reply_to_id: 1 }),
        comment({ id: 3, body: "Thanks.", in_reply_to_id: 1 }),
        comment({ id: 4, body: "Unrelated." }),
      ],
      { ...options, canWrite: true },
    );

    expect(items).toHaveLength(2);
    expect(items[0]?.body).toBe("The range is wrong.");
    // One act per thread, its replies in the order they were written, and no anchor
    // repeated on a reply: the thread already says where it sits.
    expect(items[0]?.replies?.map((reply) => reply.body)).toEqual(["Narrowed it.", "Thanks."]);
    expect(items[0]?.path).toBe("src/hooks/reasons.ts");
    expect(items[0]?.replies?.[0]?.path).toBeUndefined();
  });

  test("a writer is offered resolve and reply, a reader only reads", () => {
    const one = [comment({ id: 1 })];
    const writer = commentThreads(one, { ...options, canWrite: true })[0];
    expect(writer?.resolution).toEqual({
      action: "/acme/widgets/pull/7/comments/1/resolve",
      next: options.next,
      resolved: false,
    });
    expect(writer?.replyTo?.action).toBe("/acme/widgets/pull/7/comments/1/reply");

    const reader = commentThreads(one, { ...options, canWrite: false })[0];
    expect(reader?.resolution).toBeUndefined();
    expect(reader?.replyTo).toBeUndefined();
  });

  test("a resolved thread says so and offers the act that reopens it", () => {
    const items = commentThreads(
      [comment({ id: 1, resolved: true, resolved_by: { login: "anner" } })],
      {
        ...options,
        canWrite: true,
      },
    );
    expect(items[0]?.resolved).toEqual({ by: "anner" });
    expect(items[0]?.resolution?.resolved).toBe(true);
  });

  test("a reply whose thread is gone is drawn as its own thread", () => {
    // The root was deleted, and the reply is still a comment somebody can read: it takes
    // the anchor it was written on rather than disappearing from the conversation.
    const items = commentThreads([comment({ id: 2, in_reply_to_id: 1, line: 9 })], options);
    expect(items).toHaveLength(1);
    expect(items[0]?.path).toBe("src/hooks/reasons.ts:9");
  });
});

describe("a suggested change is drawn in the thread (0103)", () => {
  const proposal = (lines: string) => `Both guards are one:\n\n\`\`\`suggestion\n${lines}\n\`\`\``;

  test("a writer sees the proposal, numbered from the anchor, and the apply form", () => {
    const items = commentThreads(
      [comment({ id: 1, line: 9, start_line: 8, body: proposal("return;\nreturn;") })],
      { ...options, canWrite: true },
    );
    // The fence is the proposal, not prose: the words are drawn first and the block after.
    expect(items[0]?.body).toBe("Both guards are one:");
    expect(items[0]?.suggestion?.replacement).toBe("return;\nreturn;");
    expect(items[0]?.suggestion?.startLine).toBe(8);
    expect(items[0]?.suggestion?.apply).toEqual({
      action: "/acme/widgets/pull/7/comments/1/apply-suggestion",
      next: options.next,
    });
  });

  test("a reader sees the proposal and no control at all", () => {
    const reader = commentThreads([comment({ id: 1, line: 9, body: proposal("return;") })], {
      ...options,
      canWrite: false,
    })[0];
    expect(reader?.suggestion?.replacement).toBe("return;");
    expect(reader?.suggestion?.apply).toBeUndefined();
  });

  test("a suggestion in a reply is drawn under the reply, and a comment with no line has none", () => {
    const [thread] = commentThreads(
      [
        comment({ id: 1, line: 9, body: "A thread." }),
        comment({ id: 2, line: 9, in_reply_to_id: 1, body: proposal("return;") }),
      ],
      { ...options, canWrite: true },
    );
    expect(thread?.replies?.[0]?.suggestion?.apply?.action).toContain(
      "/comments/2/apply-suggestion",
    );

    const [unlined] = commentThreads([comment({ id: 3, body: proposal("return;") })], options);
    expect(unlined?.suggestion).toBeUndefined();
    expect(unlined?.body).toContain("```suggestion");
  });
});
