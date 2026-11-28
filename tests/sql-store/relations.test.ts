import { afterEach, describe, expect, test } from "bun:test";

import { auditStatement } from "../../src/store/sql-store";
import { relationId } from "../../src/store/types";
import type { AtomicRelationTable, RelationRecord } from "../../src/store/types";
import { NOW, auditRecord, cleanup, harness } from "./fixtures";

afterEach(cleanup);

function relation(kind: "blocks" | "subtask"): RelationRecord {
  return {
    id: relationId(kind, { scope: "acme/widgets", number: 1 }, { scope: "other/repo", number: 2 }),
    version: 1,
    kind,
    fromScope: "acme/widgets",
    fromNumber: 1,
    toScope: "other/repo",
    toNumber: 2,
    createdBy: "octocat",
    createdAt: NOW,
  };
}

describe("0110 — the relation table is two lookups", () => {
  test("touching reads both ends through their own index", async () => {
    const { driver } = await harness();
    // The predicate `SqlRelations.touching` runs. A planner that cannot use both indexes
    // would report a scan of the shared table, which is the one thing this shape forbids.
    const plan = await driver.query<{ detail: string }>(
      `EXPLAIN QUERY PLAN
       SELECT id FROM issue_relations
        WHERE (from_scope = ? AND from_number = ?)
           OR (to_scope = ? AND to_number = ?)`,
      ["acme/widgets", 1, "acme/widgets", 1],
    );
    const details = plan.map((row) => row.detail);

    expect(details.join(" | ")).toContain("issue_relations_by_from");
    expect(details.join(" | ")).toContain("issue_relations_by_to");
    expect(details.some((detail) => /\bSCAN\b/.test(detail))).toBe(false);
  });
});

describe("0038 — a relation and its audit row are one write", () => {
  test("an audit row that cannot be written leaves the relation unwritten", async () => {
    const { store } = await harness();
    const existing = auditRecord("audit-1");
    await store.appendAudit(existing);

    // The audit id collides, so the batch fails; the insert in front of it must roll back
    // with it.
    const atomic = store.relations as AtomicRelationTable;
    await expect(atomic.putWith(relation("blocks"), [auditStatement(existing)])).rejects.toThrow();

    expect(await store.relations.get(relation("blocks").id)).toBeUndefined();
    expect(await store.relations.touching("acme/widgets", 1)).toEqual([]);
  });
});
