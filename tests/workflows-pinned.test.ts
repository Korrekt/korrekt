import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const workflows = join(import.meta.dir, "..", ".github", "workflows");

function usesLines(): Array<{ file: string; line: number; value: string }> {
  const found: Array<{ file: string; line: number; value: string }> = [];
  for (const file of new Bun.Glob("*.y*ml").scanSync({ cwd: workflows })) {
    const lines = readFileSync(join(workflows, file), "utf8").split("\n");
    lines.forEach((text, index) => {
      const match = /^\s*(?:-\s*)?uses:\s*(\S+)/.exec(text);
      if (match) found.push({ file, line: index + 1, value: match[1]! });
    });
  }
  return found;
}

/**
 * A tag is a moving target: the action's owner, or anyone who compromises the account,
 * can repoint it. A commit is the exact tree that was reviewed.
 */
describe("the actions a workflow runs", () => {
  test("every action is pinned to a commit, with the tag it was at in a comment", () => {
    const lines = usesLines();
    expect(lines.length).toBeGreaterThan(0);
    for (const { file, line, value } of lines) {
      expect({ file, line, value, pinned: /^[^@]+@[0-9a-f]{40}$/.test(value) }).toMatchObject({
        pinned: true,
      });
    }
    const text = readFileSync(join(workflows, "ci.yaml"), "utf8");
    expect(text).toMatch(/@[0-9a-f]{40} # v\d/);
  });
});
