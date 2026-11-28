import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const script = join(import.meta.dir, "..", ".githooks", "commit-msg");
const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** Exit status of the hook when it is handed this message. */
function check(message: string): number {
  const dir = mkdtempSync(join(tmpdir(), "korrekt-commit-msg-"));
  dirs.push(dir);
  const file = join(dir, "message");
  writeFileSync(file, message);
  return Bun.spawnSync(["sh", script, file]).exitCode ?? 1;
}

test("refuses a credit line that names an AI tool", () => {
  expect(
    check("feat: x\n\nCo-Authored-By: Copilot <223556219+Copilot@users.noreply.github.com>\n"),
  ).toBe(1);
  expect(check("fix: y\n\nCo-authored-by: Claude <noreply@anthropic.com>\n")).toBe(1);
  expect(check("docs: z\n\n🤖 Generated with Claude Code\n")).toBe(1);
  expect(check("docs: z\n\nGenerated with OpenAI Codex\n")).toBe(1);
});

test("allows an ordinary message and a human co-author", () => {
  expect(check("feat: x\n\nWhy it changed.\n")).toBe(0);
  expect(check("feat: x\n\nCo-authored-by: Jane Doe <jane@example.com>\n")).toBe(0);
  // Discussing tools is not crediting one.
  expect(check("docs: remove the AI credit line\n")).toBe(0);
});
