import { describe, expect, test } from "bun:test";

import {
  countLines,
  evaluateBudget,
  isMeasured,
  pruneBudget,
  type Budget,
} from "../scripts/lint-budget";

const budget = (files: Record<string, number> = {}): Budget => ({ max: 300, files });

describe("the line budget", () => {
  test("counts a trailing line that has no newline", () => {
    expect(countLines("")).toBe(0);
    expect(countLines("\n")).toBe(1);
    expect(countLines("a")).toBe(1);
    expect(countLines("a\n")).toBe(1);
    expect(countLines("a\nb")).toBe(2);
    expect(countLines("a\nb\n")).toBe(2);
  });

  test("a file at the limit is allowed; one past it is not", () => {
    expect(evaluateBudget([{ path: "a.ts", lines: 300 }], budget())).toEqual([]);
    expect(evaluateBudget([{ path: "a.ts", lines: 301 }], budget())).toEqual([
      { path: "a.ts", lines: 301, kind: "over" },
    ]);
  });

  test("a ledger row is a ceiling, not an entitlement", () => {
    const ledger = budget({ "big.ts": 900 });
    expect(evaluateBudget([{ path: "big.ts", lines: 900 }], ledger)).toEqual([]);
    expect(evaluateBudget([{ path: "big.ts", lines: 700 }], ledger)).toEqual([]);
    expect(evaluateBudget([{ path: "big.ts", lines: 901 }], ledger)).toEqual([
      { path: "big.ts", lines: 901, kind: "grew", allowed: 900 },
    ]);
  });

  test("a row that is no longer needed must be removed", () => {
    expect(evaluateBudget([{ path: "big.ts", lines: 300 }], budget({ "big.ts": 900 }))).toEqual([
      { path: "big.ts", lines: 300, kind: "stale", allowed: 900 },
    ]);
    expect(evaluateBudget([], budget({ "gone.ts": 900 }))).toEqual([
      { path: "gone.ts", lines: 0, kind: "stale" },
    ]);
  });

  test("pruning drops finished rows and never blesses growth", () => {
    const ledger = budget({ "small.ts": 400, "big.ts": 900, "gone.ts": 500 });
    const files = [
      { path: "small.ts", lines: 120 },
      { path: "big.ts", lines: 950 },
      { path: "new.ts", lines: 1000 },
    ];
    expect(pruneBudget(files, ledger)).toEqual({ max: 300, files: { "big.ts": 900 } });
  });

  test("format-bound files are exempt; authored code is not", () => {
    expect(isMeasured("src/store/schema/0001-init.sql")).toBe(false);
    expect(isMeasured("proto/enroute/hook/v1alpha1/hook.proto")).toBe(false);
    expect(isMeasured("docs/contributor/design/framework.css")).toBe(false);
    expect(isMeasured("docs/contributor/design/mocks/login.html")).toBe(false);
    expect(isMeasured("docs/contributor/design/README.md")).toBe(true);
    expect(isMeasured("src/web/console/index.tsx")).toBe(true);
    expect(isMeasured("src/store/schema/README.md")).toBe(true);
  });

  test("this repository is inside its budget", () => {
    const result = Bun.spawnSync(["bun", "scripts/lint.ts"], { stderr: "pipe" });
    expect(result.stderr.toString()).toBe("");
    expect(result.exitCode).toBe(0);
  });
});
