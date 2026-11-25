import { describe, expect, test } from "bun:test";

import { parsePipeline } from "../../src/ci/config";

describe("parsePipeline", () => {
  test("accepts a pipeline and fills the defaults", () => {
    const parsed = parsePipeline(
      ["jobs:", "  build:", "    steps:", "      - run: echo hi"].join("\n"),
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.pipeline.events).toEqual(["push"]);
    expect(parsed.pipeline.jobs[0]).toMatchObject({
      id: "build",
      image: "alpine:3.20",
      timeoutSeconds: 900,
    });
  });

  test("refuses an unknown key by name rather than ignoring it", () => {
    const parsed = parsePipeline(
      ["jobs:", "  build:", "    script: echo hi", "    steps:", "      - run: echo hi"].join("\n"),
    );
    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    expect(parsed.errors.join(" ")).toContain("“script”");
  });

  test("refuses a needs that names no job, and a cycle", () => {
    const unknown = parsePipeline(
      ["jobs:", "  build:", "    needs: [ghost]", "    steps:", "      - run: x"].join("\n"),
    );
    expect(unknown.ok).toBe(false);

    const cycle = parsePipeline(
      [
        "jobs:",
        "  a:",
        "    needs: [b]",
        "    steps:",
        "      - run: x",
        "  b:",
        "    needs: [a]",
        "    steps:",
        "      - run: y",
      ].join("\n"),
    );
    expect(cycle.ok).toBe(false);
    if (cycle.ok) return;
    expect(cycle.errors.join(" ")).toContain("cycle");
  });
});
