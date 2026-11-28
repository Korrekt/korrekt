#!/usr/bin/env bun
/**
 * `bun lint` also refuses attribution to an AI tool (AGENTS rule 15).
 *
 * A tool is not an author. A credit line is not prose that drifts — it is an exact
 * pattern with a handful of spellings — and it is cheap to refuse here, before it is
 * committed. The commit-message half is `.githooks/commit-msg`; this is the file half.
 *
 * Only attribution patterns are matched. A document may discuss these tools; it may not
 * credit one.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

/** The guard's own vocabulary. Exempt so the check does not flag itself. */
const SKIP = new Set([
  ".githooks/commit-msg",
  "scripts/attribution.ts",
  "tests/attribution.test.ts",
  "tests/commit-msg-guard.test.ts",
  "bun.lock",
]);

const TOOL = String.raw`(copilot|claude|anthropic|openai|chatgpt|gemini|codex)`;

const PATTERNS: RegExp[] = [
  new RegExp(String.raw`^\s*(co-authored-by|signed-off-by|assisted-by):.*\b${TOOL}\b`, "i"),
  new RegExp(String.raw`\b(generated|made|written) (with|by) ${TOOL}\b`, "i"),
  /223556219\+copilot@users\.noreply\.github\.com/i,
  /🤖/u,
];

export interface AttributionFinding {
  path: string;
  line: number;
  text: string;
}

/** Every attribution line in one file, for the caller to print or assert on. */
export function attributionFindings(path: string, text: string): AttributionFinding[] {
  if (SKIP.has(path)) return [];
  const findings: AttributionFinding[] = [];
  const lines = text.split("\n");
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? "";
    if (PATTERNS.some((pattern) => pattern.test(line))) {
      findings.push({ path, line: index + 1, text: line.trim() });
    }
  }
  return findings;
}

if (import.meta.main) {
  const root = join(import.meta.dir, "..");
  const listed = Bun.spawnSync(["git", "ls-files", "-z"], { cwd: root });
  if (listed.exitCode !== 0) {
    console.error("git ls-files failed; attribution is checked over tracked files only");
    process.exit(2);
  }
  const files = listed.stdout.toString().split("\0").filter(Boolean);
  const findings: AttributionFinding[] = [];
  for (const path of files) {
    if (SKIP.has(path)) continue;
    let bytes: Uint8Array;
    try {
      bytes = readFileSync(join(root, path));
    } catch {
      continue;
    }
    if (bytes.subarray(0, 8000).includes(0)) continue;
    findings.push(...attributionFindings(path, new TextDecoder().decode(bytes)));
  }

  if (findings.length === 0) {
    console.log(`attribution: ${files.length} files credit nobody`);
    process.exit(0);
  }
  for (const finding of findings) {
    console.error(`${finding.path}:${finding.line}: ${finding.text}`);
  }
  console.error(
    `\n${findings.length} attribution line(s). A tool is not an author (AGENTS rule 15).`,
  );
  process.exit(1);
}
