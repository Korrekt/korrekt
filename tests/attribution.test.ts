import { describe, expect, test } from "bun:test";

import { attributionFindings } from "../scripts/attribution";

describe("attribution guard", () => {
  test("flags a credit line that names a tool", () => {
    expect(
      attributionFindings(
        "src/x.ts",
        "// Co-Authored-By: Copilot <223556219+Copilot@users.noreply.github.com>",
      ),
    ).toHaveLength(1);
    expect(attributionFindings("docs/x.md", "Generated with Claude Code")).toHaveLength(1);
    expect(attributionFindings("CHANGELOG.md", "🤖 Generated with an assistant")).toHaveLength(1);
  });

  test("leaves a human co-author and prose about tools alone", () => {
    expect(attributionFindings("src/x.ts", "Co-authored-by: Jane <jane@example.com>")).toEqual([]);
    expect(attributionFindings("docs/x.md", "A tool is not an author.")).toEqual([]);
  });

  test("exempts the guard's own vocabulary", () => {
    expect(attributionFindings(".githooks/commit-msg", "Co-authored-by: Copilot")).toEqual([]);
  });
});
