import { describe, expect, test } from "bun:test";

import { parseUnifiedDiff } from "../src/web/pages";

const lines = (...patch: string[]) => patch.join("\n");

describe("unified patch rows", () => {
  test("numbers context, removed and added lines on their own side", () => {
    const [file] = parseUnifiedDiff(
      lines(
        "diff --git a/src/a.ts b/src/a.ts",
        "index 1111111..2222222 100644",
        "--- a/src/a.ts",
        "+++ b/src/a.ts",
        "@@ -8,3 +8,4 @@",
        " const keep = 1;",
        "-const gone = 2;",
        "+const fresh = 2;",
        "+const also = 3;",
        " tail();",
      ),
    );

    expect(file?.path).toBe("src/a.ts");
    expect(file?.additions).toBe(2);
    expect(file?.deletions).toBe(1);
    expect(file?.binary).toBe(false);
    expect(file?.lines.map((line) => line.kind)).toEqual([
      "hunk",
      "context",
      "del",
      "add",
      "add",
      "context",
    ]);

    const [hunk, keep, gone, fresh, also, tail] = file?.lines ?? [];
    expect(hunk?.content).toBe("@@ -8,3 +8,4 @@");
    expect(hunk?.oldNumber).toBeUndefined();
    expect(hunk?.newNumber).toBeUndefined();

    expect(keep).toEqual({
      kind: "context",
      oldNumber: 8,
      newNumber: 8,
      content: "const keep = 1;",
    });
    // A removed line has an old number and no new one.
    expect(gone).toEqual({ kind: "del", oldNumber: 9, content: "const gone = 2;" });
    // An added line has a new number and no old one.
    expect(fresh).toEqual({ kind: "add", newNumber: 9, content: "const fresh = 2;" });
    expect(also).toEqual({ kind: "add", newNumber: 10, content: "const also = 3;" });
    expect(tail).toEqual({ kind: "context", oldNumber: 10, newNumber: 11, content: "tail();" });
  });

  test("keeps leading whitespace and tabs byte for byte", () => {
    const content = "\tif (x) {\u0020\u0020";
    const [file] = parseUnifiedDiff(lines("@@ -1,1 +1,2 @@", " unchanged", `+${content}`));
    expect(file?.lines[1]?.content).toBe("unchanged");
    expect(file?.lines[2]?.content).toBe(content);
  });

  test("an empty line in the patch stays an empty content row", () => {
    const [file] = parseUnifiedDiff(lines("@@ -1,1 +1,2 @@", " ", "+"));
    expect(file?.lines[1]).toEqual({ kind: "context", oldNumber: 1, newNumber: 1, content: "" });
    expect(file?.lines[2]).toEqual({ kind: "add", newNumber: 2, content: "" });
  });

  test("the no-newline marker is neutral and consumes no line number", () => {
    const [file] = parseUnifiedDiff(
      lines(
        "@@ -1,1 +1,1 @@",
        "-old",
        "\\ No newline at end of file",
        "+new",
        "\\ No newline at end of file",
      ),
    );
    expect(file?.lines.map((line) => line.kind)).toEqual(["hunk", "del", "meta", "add", "meta"]);
    expect(file?.lines[2]).toEqual({ kind: "meta", content: "\\ No newline at end of file" });
    expect(file?.lines[4]?.oldNumber).toBeUndefined();
    expect(file?.lines[4]?.newNumber).toBeUndefined();
  });

  test("a trailing newline does not add a phantom row", () => {
    const [file] = parseUnifiedDiff(lines("@@ -1,1 +1,1 @@", " one", ""));
    expect(file?.lines).toHaveLength(2);
    expect(file?.lines[1]?.content).toBe("one");
  });

  test("a patch missing its trailing newline keeps its last line", () => {
    const [file] = parseUnifiedDiff(
      lines("diff --git a/x b/x", "--- a/x", "+++ b/x", "@@ -1,1 +1,1 @@", "-one", "+two"),
    );
    expect(file?.lines.at(-1)).toEqual({ kind: "add", newNumber: 1, content: "two" });
  });

  test("a binary file has no hunks and names itself from the git header", () => {
    const [file] = parseUnifiedDiff(
      lines(
        "diff --git a/logo.png b/logo.png",
        "new file mode 100644",
        "Binary files /dev/null and b/logo.png differ",
      ),
    );
    expect(file?.path).toBe("logo.png");
    expect(file?.binary).toBe(true);
    expect(file?.additions).toBe(0);
    expect(file?.deletions).toBe(0);
    expect(file?.lines).toEqual([
      { kind: "meta", content: "Binary files /dev/null and b/logo.png differ" },
    ]);
  });

  test("an empty patch has no files", () => {
    expect(parseUnifiedDiff("")).toEqual([]);
    expect(parseUnifiedDiff("\n")).toEqual([]);
  });

  test("splits several files, taking the path from whichever side is not /dev/null", () => {
    const files = parseUnifiedDiff(
      lines(
        "diff --git a/added.txt b/added.txt",
        "new file mode 100644",
        "--- /dev/null",
        "+++ b/added.txt",
        "@@ -0,0 +1,1 @@",
        "+one",
        "diff --git a/removed.txt b/removed.txt",
        "deleted file mode 100644",
        "--- a/removed.txt",
        "+++ /dev/null",
        "@@ -1,1 +0,0 @@",
        "-gone",
      ),
    );
    expect(files.map((file) => file.path)).toEqual(["added.txt", "removed.txt"]);
    expect(files.map((file) => file.additions)).toEqual([1, 0]);
    expect(files.map((file) => file.deletions)).toEqual([0, 1]);
  });
});
