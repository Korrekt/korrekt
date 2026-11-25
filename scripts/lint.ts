#!/usr/bin/env bun
/**
 * `bun lint` — the line budget.
 *
 * Bun ships a formatter (`bun fmt`) and a type checker (`bun check`), but no length
 * rule, so this is the one lint the repository owns. It is deliberately about one
 * thing: no tracked text file may exceed `MAX_LINES`, and the files that did when the
 * rule landed are listed in `lint-budget.json` with the count they had. That ledger is
 * a ratchet — `--fix` removes rows that are no longer needed and refuses to raise one.
 *
 * Generated lockfiles are not authored text and are skipped; binary files have no
 * meaningful line count.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import {
  countLines,
  evaluateBudget,
  isMeasured,
  pruneBudget,
  type Budget,
  type FileMeasure,
} from "./lint-budget";

const MAX_LINES = 300;
const LEDGER_PATH = join(import.meta.dir, "..", "lint-budget.json");
const SKIP = new Set(["bun.lock"]);

function trackedFiles(): string[] {
  const result = Bun.spawnSync(["git", "ls-files", "-z"], { cwd: join(import.meta.dir, "..") });
  if (result.exitCode !== 0) {
    console.error("git ls-files failed; the budget is measured over tracked files only");
    process.exit(2);
  }
  return result.stdout.toString().split("\0").filter(Boolean);
}

function isBinary(bytes: Uint8Array): boolean {
  return bytes.subarray(0, 8000).includes(0);
}

function measure(): FileMeasure[] {
  const root = join(import.meta.dir, "..");
  const measures: FileMeasure[] = [];
  for (const path of trackedFiles()) {
    if (SKIP.has(path) || !isMeasured(path)) continue;
    let bytes: Uint8Array;
    try {
      bytes = readFileSync(join(root, path));
    } catch {
      // Deleted in the worktree but still in the index. A ledger row for it is stale,
      // which is exactly what the caller should be told.
      continue;
    }
    if (isBinary(bytes)) continue;
    measures.push({ path, lines: countLines(new TextDecoder().decode(bytes)) });
  }
  return measures;
}

function readLedger(): Budget {
  if (!existsSync(LEDGER_PATH)) return { max: MAX_LINES, files: {} };
  const parsed = JSON.parse(readFileSync(LEDGER_PATH, "utf8")) as Partial<Budget>;
  return { max: parsed.max ?? MAX_LINES, files: parsed.files ?? {} };
}

function writeLedger(budget: Budget): void {
  const sorted = Object.fromEntries(
    Object.entries(budget.files).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
  );
  writeFileSync(LEDGER_PATH, `${JSON.stringify({ max: budget.max, files: sorted }, null, 2)}\n`);
}

function report(files: FileMeasure[], budget: Budget): number {
  const findings = evaluateBudget(files, budget);
  if (findings.length === 0) {
    const ledgered = Object.keys(budget.files).length;
    console.log(
      `line budget: ${files.length} files within ${budget.max} lines` +
        (ledgered > 0 ? `; ${ledgered} grandfathered and must not grow` : ""),
    );
    return 0;
  }
  for (const finding of findings) {
    if (finding.kind === "over") {
      console.error(`${finding.path}: ${finding.lines} lines, over the ${budget.max}-line limit`);
    } else if (finding.kind === "grew") {
      console.error(
        `${finding.path}: ${finding.lines} lines, grew past its ${finding.allowed}-line budget`,
      );
    } else {
      console.error(
        `${finding.path}: now ${finding.lines} lines; remove its lint-budget.json entry`,
      );
    }
  }
  console.error(
    `\n${findings.length} violation(s). Split the file, or run \`bun lint --fix\` to drop ledger rows the work has earned.`,
  );
  return 1;
}

if (import.meta.main) {
  const files = measure();
  const ledgerExists = existsSync(LEDGER_PATH);
  if (process.argv.includes("--seed")) {
    if (ledgerExists) {
      console.error("lint-budget.json exists; seeding would bless growth. Prune instead.");
      process.exit(2);
    }
    const over = files.filter((file) => file.lines > MAX_LINES);
    writeLedger({ max: MAX_LINES, files: Object.fromEntries(over.map((f) => [f.path, f.lines])) });
    console.log(`seeded ${over.length} grandfathered files at ${MAX_LINES} lines`);
    process.exit(0);
  }
  let budget = readLedger();
  if (process.argv.includes("--fix")) {
    const pruned = pruneBudget(files, budget);
    const removed = Object.keys(budget.files).length - Object.keys(pruned.files).length;
    writeLedger(pruned);
    console.log(`pruned ${removed} ledger row(s)`);
    budget = pruned;
  }
  process.exit(report(files, budget));
}
