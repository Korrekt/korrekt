import { describe, expect, test } from "bun:test";

import { suggestionOf } from "../src/policy/suggestions";

/**
 * A suggested change (0103): a ```suggestion fenced block, the format GitHub and GitLab
 * both read. The parser is pure, so these are the shapes a comment body comes in.
 */

const anchored = (body: string, over: { line?: number; startLine?: number } = {}) =>
  suggestionOf({
    body,
    line: over.line ?? 9,
    ...(over.startLine ? { startLine: over.startLine } : {}),
  });

describe("a suggestion is a fenced block, read from the comment's body (0103)", () => {
  test("plain text carries no suggestion", () => {
    expect(anchored("This narrows the range.")).toBeUndefined();
    expect(anchored("")).toBeUndefined();
    expect(anchored("Use `code` and a list:\n\n- one\n- two")).toBeUndefined();
  });

  test("one block is the proposal, and its lines are the replacement", () => {
    const suggestion = anchored("```suggestion\nreturn 1;\nreturn 2;\n```");
    expect(suggestion?.replacement).toBe("return 1;\nreturn 2;");
    expect(suggestion?.body).toBe("");
    expect(suggestion?.startLine).toBe(9);
    expect(suggestion?.endLine).toBe(9);
  });

  test("a block in the middle of words keeps the words on both sides", () => {
    const suggestion = anchored(
      "Both guards are the same:\n\n```suggestion\nif (!a) return;\n```\n\nSo fold them.",
    );
    expect(suggestion?.replacement).toBe("if (!a) return;");
    // The fence is drawn as the proposal, not printed as prose a second time.
    expect(suggestion?.body).toBe("Both guards are the same:\n\nSo fold them.");
  });

  test("a language block is not a suggestion", () => {
    expect(anchored("```ts\nconst x = 1;\n```")).toBeUndefined();
    expect(anchored("```\nconst x = 1;\n```")).toBeUndefined();
    expect(anchored("```suggestions\nx\n```")).toBeUndefined();
  });

  test("a fence that never closes proposes nothing", () => {
    // A proposal is a complete block; an unclosed one is somebody still typing, and
    // guessing at "everything after the fence" would apply text nobody proposed.
    expect(anchored("```suggestion\nhalf an edit")).toBeUndefined();
    // A suggestion quoted inside a longer fence is an example of one, not a proposal.
    expect(anchored("````md\n```suggestion\nx\n```\n````")).toBeUndefined();
  });

  test("the first suggestion wins", () => {
    const suggestion = anchored("```suggestion\nfirst\n```\n\nor:\n\n```suggestion\nsecond\n```");
    expect(suggestion?.replacement).toBe("first");
    // The second block is left out of the words too: one comment proposes one change, and
    // drawing the other as prose would show two edits and apply one.
    expect(suggestion?.body).toBe("or:");
  });

  test("a comment with no line has nowhere to put an edit", () => {
    expect(suggestionOf({ body: "```suggestion\nx\n```" })).toBeUndefined();
  });

  test("a range is the anchor: start_line to line, inclusive (0101)", () => {
    const suggestion = anchored("```suggestion\nfolded\n```", { line: 12, startLine: 9 });
    expect(suggestion?.startLine).toBe(9);
    expect(suggestion?.endLine).toBe(12);
  });

  test("a CRLF body reads the same as one with LF", () => {
    const suggestion = anchored("Both guards:\r\n\r\n```suggestion\r\nreturn;\r\n```\r\n");
    expect(suggestion?.replacement).toBe("return;");
    expect(suggestion?.body).toBe("Both guards:");
  });
});
