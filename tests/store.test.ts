import { afterEach, describe, expect, test } from "bun:test";
import { appendFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createJsonlStore, ConflictError, CorruptStoreError } from "../src/store/store";
import type { IssueRecord } from "../src/store/types";

const dirs: string[] = [];

function dataDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "korrekt-store-"));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function issue(id: string, number: number, version: number): IssueRecord {
  return {
    id,
    version,
    number,
    title: `Issue ${number}`,
    body: "",
    state: "open",
    locked: false,
    author: { sub: "user-1", login: "octocat" },
    assignees: [],
    labels: [],
    commentCount: 0,
    createdAt: 1000,
    updatedAt: 1000,
  };
}

describe("jsonl store", () => {
  test("round-trips a record through the log and a reopen", () => {
    const dir = dataDir();
    const first = createJsonlStore({ dataDir: dir, lock: false });
    first.repo("acme/widgets").issues.put(issue("1", 1, 1), 0);
    first.close();

    const second = createJsonlStore({ dataDir: dir, lock: false });
    expect(second.repo("acme/widgets").issues.get("1")?.title).toBe("Issue 1");
    second.close();
  });

  test("a snapshot plus its tail replays to the same state", () => {
    const dir = dataDir();
    const first = createJsonlStore({ dataDir: dir, lock: false });
    const issues = first.repo("acme/widgets").issues;
    issues.put(issue("1", 1, 1), 0);
    first.flush();
    issues.put(issue("2", 2, 1), 0);
    first.close();

    const second = createJsonlStore({ dataDir: dir, lock: false });
    expect(second.repo("acme/widgets").issues.list().map((i) => i.id)).toEqual([
      "1",
      "2",
    ]);
    second.close();
  });

  test("compare-and-set refuses two writers from the same version", () => {
    const store = createJsonlStore({ dataDir: dataDir(), lock: false });
    const issues = store.repo("acme/widgets").issues;

    const record = issue("1", 1, 1);
    issues.put(record, 0);

    expect(() => issues.put(issue("1", 1, 2), 0)).toThrow(ConflictError);
    expect(() => issues.put(issue("1", 1, 1), 1)).toThrow(ConflictError);

    issues.put(issue("1", 1, 2), 1);
    expect(issues.get("1")?.version).toBe(2);
    store.close();
  });

  test("delete is a tombstone, so a reopen does not resurrect the record", () => {
    const dir = dataDir();
    const first = createJsonlStore({ dataDir: dir, lock: false });
    first.repo("acme/widgets").issues.put(issue("1", 1, 1), 0);
    first.repo("acme/widgets").issues.delete("1", 1);
    first.close();

    const second = createJsonlStore({ dataDir: dir, lock: false });
    expect(second.repo("acme/widgets").issues.get("1")).toBeUndefined();
    second.close();
  });

  test("counters allocate once each and survive a reopen", () => {
    const dir = dataDir();
    const first = createJsonlStore({ dataDir: dir, lock: false });
    const repo = first.repo("acme/widgets");
    expect(repo.allocate("issue")).toBe(1);
    expect(repo.allocate("issue")).toBe(2);
    // Issues and pull requests share one sequence, so `/issues/3` and `/pulls/3` cannot be
    // two different objects that a lookup has to guess between.
    expect(repo.allocate("pull")).toBe(3);
    first.close();

    const second = createJsonlStore({ dataDir: dir, lock: false });
    expect(second.repo("acme/widgets").allocate("issue")).toBe(4);
    second.close();
  });

  test("a partial tail is kept as a prefix and writes are refused", () => {
    const dir = dataDir();
    const first = createJsonlStore({ dataDir: dir, lock: false });
    first.repo("acme/widgets").issues.put(issue("1", 1, 1), 0);
    first.close();

    appendFileSync(join(dir, "acme", "widgets", "issues.jsonl"), '{"op":"put","rec');

    const second = createJsonlStore({ dataDir: dir, lock: false });
    const issues = second.repo("acme/widgets").issues;
    expect(issues.get("1")?.title).toBe("Issue 1");
    expect(second.corruption()).toBeDefined();
    expect(() => issues.put(issue("2", 2, 1), 0)).toThrow(CorruptStoreError);
    second.close();
  });

  test("a repository key cannot escape the data directory", () => {
    const store = createJsonlStore({ dataDir: dataDir(), lock: false });
    expect(() => store.repo("../etc")).toThrow();
    expect(() => store.repo("acme/../../etc")).toThrow();
    store.close();
  });

  test("the writer lock refuses a second live writer", () => {
    const dir = dataDir();
    const first = createJsonlStore({ dataDir: dir });
    expect(() => createJsonlStore({ dataDir: dir })).toThrow();
    first.close();
    // Released, so it can be taken again.
    const second = createJsonlStore({ dataDir: dir });
    second.close();
  });
});
