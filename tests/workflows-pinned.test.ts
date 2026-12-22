import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const workflows = join(import.meta.dir, "..", ".github", "workflows");

function workflowFiles(): string[] {
  return [...new Bun.Glob("*.y*ml").scanSync({ cwd: workflows })].sort();
}

/**
 * Every `uses:` value in one workflow, parsed from the YAML rather than matched on a line.
 * A step may be written as a block, a flow mapping or a quoted key, and a regex over the
 * text sees only the first.
 */
function usesValues(file: string): string[] {
  const parsed = Bun.YAML.parse(readFileSync(join(workflows, file), "utf8")) as {
    jobs?: Record<string, { steps?: unknown }>;
  };
  const found: string[] = [];
  const walk = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const item of value) walk(item);
      return;
    }
    if (!value || typeof value !== "object") return;
    for (const [key, inner] of Object.entries(value)) {
      if (key === "uses" && typeof inner === "string") found.push(inner);
      else walk(inner);
    }
  };
  for (const job of Object.values(parsed?.jobs ?? {})) walk(job?.steps);
  return found;
}

/**
 * A tag is a moving target: the action's owner, or anyone who compromises the account,
 * can repoint it. A commit is the exact tree that was reviewed. An action that lives in
 * this repository (`./something`) is the checked-out tree already, so it has nothing to
 * pin.
 */
describe("the actions a workflow runs", () => {
  test("every action from another repository is pinned to a commit", () => {
    const remote = workflowFiles().flatMap((file) =>
      usesValues(file)
        .filter((value) => !value.startsWith("./"))
        .map((value) => ({ file, value })),
    );
    expect(remote.length).toBeGreaterThan(0);
    for (const { file, value } of remote) {
      expect({ file, value, pinned: /^[^@\s]+@[0-9a-f]{40}$/.test(value) }).toMatchObject({
        pinned: true,
      });
    }
  });

  test("each pin keeps the tag it was at in a comment, so a bump is readable", () => {
    let pins = 0;
    for (const file of workflowFiles()) {
      const lines = readFileSync(join(workflows, file), "utf8").split("\n");
      for (const [index, line] of lines.entries()) {
        if (!/@[0-9a-f]{40}/.test(line)) continue;
        pins += 1;
        expect({
          file,
          line: index + 1,
          commented: /@[0-9a-f]{40}\s+#\s*v\d/.test(line),
        }).toMatchObject({
          commented: true,
        });
      }
    }
    expect(pins).toBeGreaterThan(0);
  });
});
