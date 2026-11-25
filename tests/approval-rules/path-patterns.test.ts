import { describe, expect, test } from "bun:test";

import {
  patternIsClosing,
  patternIsImpossible,
  patternMatches,
} from "../../src/policy/approval-rules";
import "./fixtures";

describe("path patterns", () => {
  test("a bare directory names everything beneath it", () => {
    expect(patternMatches("tofu/frontend", "tofu/frontend/app.tsx")).toBe(true);
    expect(patternMatches("tofu/frontend", "tofu/backend/main.go")).toBe(false);
  });

  test("** crosses directories and * does not", () => {
    expect(patternMatches("tofu/**", "tofu/backend/firewall/rules.tf")).toBe(true);
    expect(patternMatches("tofu/*", "tofu/backend/firewall/rules.tf")).toBe(false);
    expect(patternMatches("**/*.ts", "src/a/b.ts")).toBe(true);
    expect(patternMatches("**/*.ts", "root.ts")).toBe(true);
  });

  test("an impossible pattern and an exclusive gap are both recognisable", () => {
    expect(patternIsImpossible("../secrets/**")).toBe(true);
    expect(patternIsImpossible("src//**")).toBe(false); // normalised, not impossible
    expect(patternIsImpossible("src/**/../**")).toBe(true);
    expect(patternIsImpossible("tofu/backend/**")).toBe(false);

    expect(patternIsClosing("factory/**")).toBe(true);
    expect(patternIsClosing("factory")).toBe(true);
    expect(patternIsClosing("src/*.ts")).toBe(false);
    expect(patternIsClosing("src/**.ts")).toBe(false);
  });
});
