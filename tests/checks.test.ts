import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { combinedStatus, contextResults, unsatisfiedChecks } from "../src/policy/checks";
import { createJsonlStore } from "../src/store/store";
import type { CheckRunRecord } from "../src/store/types";

const SHA = "a".repeat(40);
const OTHER = "b".repeat(40);
const dirs: string[] = [];

function repo() {
  const dir = mkdtempSync(join(tmpdir(), "korrekt-checks-"));
  dirs.push(dir);
  return createJsonlStore({ dataDir: dir, lock: false }).repo("acme/widgets");
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function run(overrides: Partial<CheckRunRecord>): CheckRunRecord {
  return {
    id: crypto.randomUUID(),
    version: 1,
    name: "build",
    headSha: SHA,
    status: "completed",
    conclusion: "success",
    startedAt: 1_700_000_000,
    ...overrides,
  } as CheckRunRecord;
}

describe("contextResults", () => {
  test("a later check run replaces an earlier one for the same name", async () => {
    const store = repo();
    await store.checkRuns.put(run({ name: "build", conclusion: "failure" }), 0);
    await store.checkRuns.put(
      run({ name: "build", conclusion: "success", startedAt: 1_700_000_100 }),
      0,
    );

    expect((await contextResults(store, SHA)).get("build")?.state).toBe("success");
  });

  test("runs for another commit do not count", async () => {
    const store = repo();
    await store.checkRuns.put(run({ headSha: OTHER, conclusion: "failure" }), 0);
    expect((await contextResults(store, SHA)).size).toBe(0);
  });

  test("an unfinished run is pending, and a skipped one counts as success", async () => {
    const store = repo();
    await store.checkRuns.put(
      run({ name: "slow", status: "in_progress", conclusion: undefined }),
      0,
    );
    await store.checkRuns.put(run({ name: "optional", conclusion: "skipped", startedAt: 2 }), 0);

    const results = await contextResults(store, SHA);
    expect(results.get("slow")?.state).toBe("pending");
    expect(results.get("optional")?.state).toBe("success");
  });
});

describe("unsatisfiedChecks", () => {
  test("a required check with no result is unsatisfied", async () => {
    const store = repo();
    expect(await unsatisfiedChecks(store, SHA, ["build"])).toEqual(["build"]);
  });

  test("a required check that failed, or is still running, is unsatisfied", async () => {
    const store = repo();
    await store.checkRuns.put(run({ name: "build", conclusion: "failure" }), 0);
    await store.checkRuns.put(
      run({ name: "test", status: "in_progress", conclusion: undefined }),
      0,
    );
    expect(await unsatisfiedChecks(store, SHA, ["build", "test"])).toEqual(["build", "test"]);
  });

  test("nothing required means nothing to satisfy", async () => {
    const store = repo();
    expect(await unsatisfiedChecks(store, SHA, undefined)).toEqual([]);
    expect(await unsatisfiedChecks(store, SHA, [])).toEqual([]);
  });
});

describe("combinedStatus", () => {
  test("is pending with no statuses, and success when the latest of each context passes", async () => {
    const store = repo();
    expect((await combinedStatus(store, SHA)).state).toBe("pending");

    await store.statuses.put(
      {
        id: "s-1",
        version: 1,
        sha: SHA,
        state: "pending",
        context: "ci/lint",
        creator: "runner",
        createdAt: 10,
      },
      0,
    );
    await store.statuses.put(
      {
        id: "s-2",
        version: 1,
        sha: SHA,
        state: "success",
        context: "ci/lint",
        creator: "runner",
        createdAt: 20,
      },
      0,
    );

    const combined = await combinedStatus(store, SHA);
    expect(combined.state).toBe("success");
    // Both records are reported, but only the latest per context decides the state.
    expect(combined.total_count).toBe(1);
  });

  test("one failure is a failure, whatever else passed", async () => {
    const store = repo();
    for (const [id, state, context] of [
      ["s-1", "success", "ci/lint"],
      ["s-2", "failure", "ci/test"],
    ] as const) {
      await store.statuses.put(
        { id, version: 1, sha: SHA, state, context, creator: "runner", createdAt: 10 },
        0,
      );
    }
    expect((await combinedStatus(store, SHA)).state).toBe("failure");
  });
});
