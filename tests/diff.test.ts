import { describe, expect, test } from "bun:test";

import { diffLines, toHunks, unifiedDiff } from "../src/lib/diff";

function applied(oldText: string, ops: ReturnType<typeof diffLines>): string {
  return ops
    .filter((op) => op.type !== "delete")
    .map((op) => op.line)
    .join("\n");
}

describe("line diff", () => {
  test("reconstructs the new side and marks changes", () => {
    const ops = diffLines("a\nb\nc\n", "a\nB\nc\nd\n");
    expect(applied("a\nb\nc\n", ops)).toBe("a\nB\nc\nd");
    expect(ops.some((op) => op.type === "delete" && op.line === "b")).toBe(true);
    expect(ops.some((op) => op.type === "insert" && op.line === "B")).toBe(true);
  });

  test("handles an empty old side and an unchanged file", () => {
    const added = diffLines("", "one\ntwo\n");
    expect(added.every((op) => op.type === "insert")).toBe(true);
    expect(toHunks(diffLines("same\n", "same\n"))).toEqual([]);
  });

  test("groups nearby changes and keeps context", () => {
    const oldText = Array.from({ length: 20 }, (_, index) => `line ${index}`).join("\n");
    const newText = oldText.replace("line 2", "changed 2").replace("line 15", "changed 15");
    const hunks = toHunks(diffLines(oldText, newText), 2);
    expect(hunks.length).toBe(2);
    expect(hunks[0]?.lines).toContain("-line 2");
    expect(hunks[1]?.lines).toContain("+changed 15");
  });
});

describe("unified diff", () => {
  test("prints file headers and hunks", () => {
    const text = unifiedDiff({
      path: "src/a.ts",
      oldText: "one\ntwo\n",
      newText: "one\nthree\n",
    });
    expect(text).toContain("diff --git a/src/a.ts b/src/a.ts");
    expect(text).toContain("--- a/src/a.ts");
    expect(text).toContain("+++ b/src/a.ts");
    expect(text).toContain("@@ -1,2 +1,2 @@");
    expect(text).toContain("-two");
    expect(text).toContain("+three");
  });

  test("marks added, removed and binary files", () => {
    expect(unifiedDiff({ path: "a", newText: "x\n" })).toContain("new file mode 100644");
    expect(unifiedDiff({ path: "a", oldText: "x\n" })).toContain("deleted file mode 100644");
    expect(unifiedDiff({ path: "a", oldText: "x", newText: "y", binary: true })).toContain(
      "Binary files",
    );
  });
});
