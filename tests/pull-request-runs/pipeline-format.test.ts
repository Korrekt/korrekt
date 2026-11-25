import { describe, expect, test } from "bun:test";

import { parsePipeline } from "../../src/ci/config";
import "./fixtures";

describe("the pipeline format", () => {
  test("accepts on: [pull_request], and says which commit a run builds", () => {
    const parsed = parsePipeline(
      ["on: [pull_request]", "jobs:", "  build:", "    steps:", "      - run: bun test"].join("\n"),
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.pipeline.events).toEqual(["pull_request"]);
    // The declaration is not a hint: a pull request run builds the proposed head, never the
    // base tip. Anything else puts the check on a commit the merge gate never reads.
    expect(parsed.pipeline.builds).toEqual({ pull_request: "head" });
  });

  test("accepts a list naming both events, once each", () => {
    const parsed = parsePipeline(
      [
        "on: [push, pull_request, push]",
        "jobs:",
        "  build:",
        "    steps:",
        "      - run: bun test",
      ].join("\n"),
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.pipeline.events).toEqual(["push", "pull_request"]);
    expect(parsed.pipeline.builds).toEqual({ push: "pushed-commit", pull_request: "head" });
  });

  test("refuses an unknown event in a list by name, as it does in a mapping", () => {
    for (const on of ["on: [pull_requests]", "on: pull_requests", "on: { pull_requests: {} }"]) {
      const parsed = parsePipeline(
        [on, "jobs:", "  build:", "    steps:", "      - run: bun test"].join("\n"),
      );
      expect(parsed.ok).toBe(false);
      if (parsed.ok) continue;
      expect(parsed.errors.join(" ")).toContain("“pull_requests”");
      expect(parsed.errors.join(" ")).toContain("expected push, pull_request or workflow_dispatch");
    }
  });
});
