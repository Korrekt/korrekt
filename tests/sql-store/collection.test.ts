import { afterEach, describe, expect, test } from "bun:test";
import { ConflictError, NotFoundError } from "../../src/store/jsonl";
import { cleanup, harness, issue, auditRecord } from "./fixtures";

afterEach(cleanup);

describe("SqlCollection", () => {
  test("round-trips a record and reports its version", async () => {
    const { store } = await harness();
    const issues = store.repo("acme/widgets").issues;
    const record = issue("1", 1, 1);

    expect(await issues.put(record, 0)).toEqual(record);
    expect(await issues.get("1")).toEqual(record);
    expect(await issues.has("1")).toBe(true);
    expect(await issues.has("2")).toBe(false);
    expect(await issues.size()).toBe(1);
    expect(await issues.nextVersion("1")).toBe(2);
  });

  test("a compare-and-set that loses is a conflict on put and on delete", async () => {
    const { store } = await harness();
    const issues = store.repo("acme/widgets").issues;

    await issues.put(issue("1", 1, 1), 0);

    // Another writer thinks the record does not exist yet.
    await expect(issues.put(issue("1", 1, 2), 0)).rejects.toBeInstanceOf(ConflictError);
    // The expected version matches but the record is not newer.
    await expect(issues.put(issue("1", 1, 1), 1)).rejects.toBeInstanceOf(ConflictError);
    // The record is newer but the writer saw an older version.
    await expect(issues.put(issue("1", 1, 3), 2)).rejects.toBeInstanceOf(ConflictError);

    await issues.put(issue("1", 1, 2), 1);
    expect((await issues.get("1"))?.version).toBe(2);

    await expect(issues.delete("1", 1)).rejects.toBeInstanceOf(ConflictError);
    await issues.delete("1", 2);
    expect(await issues.get("1")).toBeUndefined();
    expect(await issues.size()).toBe(0);
    await expect(issues.delete("1")).rejects.toBeInstanceOf(NotFoundError);
  });

  test("records are scoped to their repository key", async () => {
    const { store } = await harness();
    const first = store.repo("acme/first").issues;
    const second = store.repo("acme/second").issues;

    await first.put(issue("1", 1, 1), 0);
    await second.put(issue("1", 1, 1), 0);
    await second.put(issue("2", 2, 1), 0);

    expect((await first.list()).map((record) => record.id)).toEqual(["1"]);
    expect((await second.list()).map((record) => record.id)).toEqual(["1", "2"]);
  });

  test("lists in updated_at order with the id as a tiebreak", async () => {
    const { store } = await harness();
    const issues = store.repo("acme/widgets").issues;

    await issues.put(issue("b", 1, 1, { updatedAt: 2000 }), 0);
    await issues.put(issue("a", 2, 1, { updatedAt: 1000 }), 0);
    await issues.put(issue("c", 3, 1, { updatedAt: 2000 }), 0);

    expect((await issues.list()).map((record) => record.id)).toEqual(["a", "b", "c"]);
  });
});

describe("counters", () => {
  test("allocation returns 1 then 2, and concurrent calls cannot repeat a number", async () => {
    const { store } = await harness();
    const repo = store.repo("acme/widgets");

    expect(await repo.allocate("issue")).toBe(1);
    expect(await repo.allocate("issue")).toBe(2);

    const numbers = await Promise.all(Array.from({ length: 10 }, () => repo.allocate("issue")));
    expect([...numbers].sort((left, right) => left - right)).toEqual([
      3, 4, 5, 6, 7, 8, 9, 10, 11, 12,
    ]);

    // Issues and pull requests share the sequence, as GitHub's do.
    expect(await repo.allocate("pull")).toBe(13);
    expect((await repo.counters.get("issue"))?.next).toBe(14);
  });
});

describe("audit", () => {
  test("append is the only path: a second write conflicts and delete is refused", async () => {
    const { store, driver } = await harness();
    const record = auditRecord("a-1");

    expect(await store.appendAudit(record)).toEqual(record);
    expect(await store.audit.get("a-1")).toEqual(record);

    await expect(store.audit.put(record, 0)).rejects.toBeInstanceOf(ConflictError);
    // Any non-zero expected version means "update", which audit never does.
    await expect(store.audit.put(record, 1)).rejects.toBeInstanceOf(ConflictError);
    await expect(store.appendAudit(record)).rejects.toBeInstanceOf(ConflictError);
    await expect(store.audit.delete("a-1")).rejects.toBeInstanceOf(ConflictError);

    // The row itself never changed, which is what makes the record evidence.
    expect(await driver.query("SELECT action, detail FROM audit WHERE id = ?", ["a-1"])).toEqual([
      { action: "issue.lock", detail: JSON.stringify({ number: 1 }) },
    ]);
    expect(await store.audit.list()).toEqual([record]);
  });
});
