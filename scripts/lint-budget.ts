/**
 * The line budget, as arithmetic rather than policy. `scripts/lint.ts` gathers the
 * files and prints the verdict; this module decides what the verdict is, so the rule
 * can be tested without reading the repository.
 *
 * A file may not exceed `max` lines. The ledger grandfathers files that were already
 * over the cap when the rule landed: an entry is a ceiling, never an entitlement, so a
 * ledgered file may be split or shrink but never grow. An entry for a file that no
 * longer needs it is a violation too — a ledger that only shrinks is the point, and a
 * stale row hides that the work is done.
 */

export interface Budget {
  max: number;
  files: Record<string, number>;
}

/**
 * Files whose length is not a design smell, because their length *is* their format.
 *
 * - Migrations are ordered by filename and applied on boot; a migration split in two is
 *   two versions, and a store that already applied the first would skip neither.
 * - `proto/` is a byte-for-byte copy of Enroute's contract, kept so it can be diffed
 *   against `.reference/enroute/proto`; splitting it destroys that comparison.
 * - The design reference is plain HTML, CSS and JS with no build step (0059). A mock has
 *   to open from disk; a stylesheet has to cascade as one document. Splitting them would
 *   require the build step the design deliberately does not have.
 *
 * Everything else is authored code and is measured.
 */
const EXEMPT: RegExp[] = [
  /^src\/store\/schema\/\d+-[a-z0-9-]+\.sql$/,
  /^proto\//,
  /^docs\/contributor\/design\/.*\.(css|js|html|svg)$/,
];

export function isMeasured(path: string): boolean {
  return !EXEMPT.some((pattern) => pattern.test(path));
}

export interface FileMeasure {
  path: string;
  lines: number;
}

export type FindingKind = "over" | "grew" | "stale";

export interface Finding {
  path: string;
  lines: number;
  kind: FindingKind;
  /** The ceiling that applied to a ledgered file. */
  allowed?: number;
}

/** Newlines, plus a final unterminated line. `wc -l` counts the former only. */
export function countLines(text: string): number {
  if (text.length === 0) return 0;
  let lines = 0;
  for (let at = text.indexOf("\n"); at !== -1; at = text.indexOf("\n", at + 1)) lines += 1;
  return text.endsWith("\n") ? lines : lines + 1;
}

export function evaluateBudget(files: FileMeasure[], budget: Budget): Finding[] {
  const findings: Finding[] = [];
  const measured = new Set<string>();
  for (const file of files) {
    measured.add(file.path);
    const allowed = budget.files[file.path];
    if (file.lines > budget.max) {
      if (allowed === undefined) {
        findings.push({ path: file.path, lines: file.lines, kind: "over" });
      } else if (file.lines > allowed) {
        findings.push({ path: file.path, lines: file.lines, kind: "grew", allowed });
      }
    } else if (allowed !== undefined) {
      findings.push({ path: file.path, lines: file.lines, kind: "stale", allowed });
    }
  }
  // A ledger row for a file that no longer exists is stale in the same way: the work is
  // gone and the row would hide a future file of the same name.
  for (const path of Object.keys(budget.files)) {
    if (!measured.has(path)) findings.push({ path, lines: 0, kind: "stale" });
  }
  return findings;
}

/** Remove rows that no longer earn their place. Never raises or adds a ceiling. */
export function pruneBudget(files: FileMeasure[], budget: Budget): Budget {
  const lines = new Map(files.map((file) => [file.path, file.lines]));
  const kept: Record<string, number> = {};
  for (const [path, allowed] of Object.entries(budget.files)) {
    const current = lines.get(path);
    // Keep the existing ceiling: `--fix` prunes, it never blesses growth.
    if (current !== undefined && current > budget.max) kept[path] = allowed;
  }
  return { max: budget.max, files: kept };
}
