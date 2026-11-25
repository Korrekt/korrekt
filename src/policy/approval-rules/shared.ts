/**
 * Capacities and patterns (0027, 0028): how a path is compared, and which of several
 * matching rules wins.
 */

import type { ApprovalRule } from "./types";

export const FLOOR_CAPACITY = "floor";

export function capacityForRule(ruleId: string): string {
  return `rule:${ruleId}`;
}

export const MAX_COUNT = 10;
export const MAX_LABEL = 100;

// ── patterns ────────────────────────────────────────────────────────────────

/** Repository-relative, single slashes, no leading `./` or `/`. */
export function normalizePath(path: string): string {
  return path
    .trim()
    .replace(/^\.\//, "")
    .replace(/^\/+/, "")
    .replace(/\/{2,}/g, "/");
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * A pattern is a directory name, a directory prefix, or a glob where `**`
 * crosses slashes and `*` does not. A pattern without a wildcard names a
 * directory, so `tofu/backend` means everything beneath it.
 */
export function compilePattern(pattern: string): RegExp {
  let source = normalizePath(pattern);
  let directory = false;

  if (source === "") return /^$/;
  if (!source.includes("*")) directory = true;
  if (source.endsWith("/")) {
    source = source.replace(/\/+$/, "");
    directory = true;
  }

  let expression = "";
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index] ?? "";
    if (char !== "*") {
      expression += escapeRegex(char);
      continue;
    }
    const next = source[index + 1] ?? "";
    if (next === "*") {
      const after = source[index + 2] ?? "";
      if (after === "/") {
        // `**/` may match zero directories, so `**/*.ts` also covers a root file.
        expression += "(?:.*/)?";
        index += 2;
      } else {
        expression += ".*";
        index += 1;
      }
      continue;
    }
    expression += "[^/]*";
  }

  if (directory) expression = expression === "" ? ".*" : `${expression}/.*`;
  return new RegExp(`^${expression}$`);
}

export function patternMatches(pattern: string, path: string): boolean {
  const candidate = normalizePath(path);
  if (candidate === "") return false;
  return compilePattern(pattern).test(candidate);
}

/**
 * A pattern nothing can ever satisfy: empty, only slashes, a parent segment, or
 * a shape whose own literal example does not match it back.
 */
export function patternIsImpossible(pattern: string): boolean {
  const source = normalizePath(pattern).replace(/\/+$/, "");
  if (source === "") return true;
  if (source.includes("\\") || source.includes("//")) return true;
  if (source.split("/").some((segment) => segment === "" || segment === "." || segment === "..")) {
    return true;
  }
  if (source.replace(/[*\/]/g, "") === "") return false; // `**` and `*` can match something.
  if (!source.includes("*")) return false; // a bare directory name is a prefix

  const example = source
    .replace(/\*\*\//g, "probe/")
    .replace(/\*\*/g, "probe")
    .replace(/\*/g, "probe")
    .replace(/\/+$/, "");
  return !patternMatches(source, example === "" ? "probe" : example);
}

/**
 * An exclusive rule claims every path beneath its literal prefix. A partial
 * final segment (`src/*.ts`) would hand the rest of `src/` back to the broader
 * rules it just suppressed, leaving those paths with no requirement at all.
 */
export function patternIsClosing(pattern: string): boolean {
  const source = normalizePath(pattern).replace(/\/+$/, "");
  if (source === "" || source === "**" || source === "*") return true;
  if (!source.includes("*")) return true; // a bare directory name is a prefix
  return source.endsWith("/**") || source.endsWith("/*");
}

export function literalPrefix(pattern: string): string {
  const source = normalizePath(pattern);
  const wildcard = source.indexOf("*");
  const literal = wildcard === -1 ? source : source.slice(0, wildcard);
  return literal.replace(/\/+$/, "");
}

export function specificity(pattern: string): number {
  return literalPrefix(pattern).length * 1000 + pattern.length;
}

/** The most specific of several matching exclusive rules. */
export function mostSpecific(rules: ApprovalRule[]): ApprovalRule {
  return [...rules].sort(
    (left, right) => specificity(right.pattern) - specificity(left.pattern),
  )[0]!;
}
