import { describe, expect, test } from "bun:test";

import { DiffLines, parseUnifiedDiff } from "../../src/web/pages/diff";
import { threadsAt, type InlineThread } from "../../src/web/pages/diff-threads";
import { NOW } from "./fixtures";
import { fixture } from "./fixture";

const WHEN = new Date(NOW * 1000).toISOString();

function thread(over: Partial<InlineThread> = {}): InlineThread {
  return { id: 1, login: "anner", when: WHEN, body: "This line is wrong.", replies: [], ...over };
}

const PATCH = [
  "diff --git a/src/a.ts b/src/a.ts",
  "--- a/src/a.ts",
  "+++ b/src/a.ts",
  "@@ -8,3 +8,3 @@",
  " keep",
  "-old line",
  "+new line",
  " tail",
].join("\n");

describe("a review thread is drawn under the row it names (0100)", () => {
  test("a comment names one side, and only that row answers it", () => {
    const rows = parseUnifiedDiff(PATCH)[0]?.lines ?? [];
    const right = thread({ line: 9 });
    const left = thread({ id: 2, line: 9, side: "LEFT" });

    // The removed line and the added line share their number in a replace hunk; the side
    // is what tells them apart, and it is why the anchor carries one.
    expect(threadsAt([right, left], { line: 9, side: "RIGHT" })).toEqual([right]);
    expect(threadsAt([right, left], { line: 9, side: "LEFT" })).toEqual([left]);
    // A comment with no side was written about the code the pull adds.
    expect(threadsAt([thread({ line: 9 })], { line: 9, side: "RIGHT" })).toHaveLength(1);
    expect(threadsAt([right], { line: 8, side: "RIGHT" })).toEqual([]);
    // A row with no number on that side cannot carry a thread there.
    expect(threadsAt([right], { line: undefined, side: "RIGHT" })).toEqual([]);
    expect(rows.length).toBeGreaterThan(0);
  });

  test("the thread is drawn after the row it names, with its replies", () => {
    const rows = parseUnifiedDiff(PATCH)[0]?.lines ?? [];
    const html = String(
      DiffLines({
        lines: rows,
        threads: [
          thread({
            line: 9,
            side: "LEFT",
            replies: [{ login: "bjorn", when: WHEN, body: "Agreed." }],
          }),
        ],
      }),
    );

    const del = html.indexOf("diffline diffline--del");
    const block = html.indexOf("diff-thread");
    const add = html.indexOf("diffline diffline--add");
    expect(del).toBeGreaterThan(-1);
    expect(block).toBeGreaterThan(del);
    expect(block).toBeLessThan(add);
    expect(html).toContain("Agreed.");
    expect(html).toContain("con__comment--reply");
  });

  test("a resolved thread says so in the diff, and a reader is offered no control", () => {
    const rows = parseUnifiedDiff(PATCH)[0]?.lines ?? [];
    const html = String(
      DiffLines({
        lines: rows,
        threads: [thread({ line: 9, resolved: { by: "bjorn" } })],
      }),
    );
    expect(html).toContain("Resolved");
    expect(html).not.toContain("/resolve");
  });
});

describe("the files page draws the pull's threads (0100)", () => {
  test("a thread anchored to a changed line appears under it, and a writer may start one", async () => {
    const { web, signedIn } = fixture({
      pull: { number: 1, title: "Change", state: "open" },
      reviewComments: [
        {
          id: 9,
          body: "This line is wrong.",
          path: "src/a.ts",
          line: 9,
          side: "RIGHT",
          created_at: WHEN,
          user: { login: "anner" },
        },
      ],
      files: [
        { filename: "src/a.ts", status: "modified", additions: 1, deletions: 1, patch: PATCH },
      ],
    });
    const cookie = await signedIn();
    const page = await (
      await web.request("/acme/widgets/pull/1/files", { headers: { cookie } })
    ).text();

    const at = (needle: string) => page.indexOf(needle);
    expect(at("This line is wrong.")).toBeGreaterThan(-1);
    expect(at('class="diff-thread"')).toBeGreaterThan(at("diffline diffline--add"));
    // The anchor is the row above, so the thread does not repeat `path:line`.
    expect(page).toContain("/acme/widgets/pull/1/comments/9/resolve");
    expect(page).toContain("Comment on a line");
    expect(page).toContain("/acme/widgets/pull/1/comments/new");
  });
});
