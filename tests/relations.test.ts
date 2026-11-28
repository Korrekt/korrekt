import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createJsonlStore } from "../src/store/store";
import { relationId } from "../src/store/types";
import type { RelationKind, RelationRecord, RelationTable } from "../src/store/types";
import { cleanup, harness } from "./sql-store/fixtures";

const dirs: string[] = [];
const open: Array<{ close(): Promise<void> }> = [];

afterEach(async () => {
  for (const store of open.splice(0)) await store.close();
  cleanup();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function relation(
  kind: RelationKind,
  from: [string, number],
  to: [string, number],
  createdAt = 1_000,
): RelationRecord {
  return {
    id: relationId(kind, { scope: from[0], number: from[1] }, { scope: to[0], number: to[1] }),
    version: 1,
    kind,
    fromScope: from[0],
    fromNumber: from[1],
    toScope: to[0],
    toNumber: to[1],
    createdBy: "octocat",
    createdAt,
  };
}

/** The double, reopened from its directory. */
function jsonl(): RelationTable {
  const dir = mkdtempSync(join(tmpdir(), "korrekt-relations-"));
  dirs.push(dir);
  const store = createJsonlStore({ dataDir: dir, lock: false });
  open.push(store);
  return store.relations;
}

/** The same table on the store the application runs, over the in-memory driver. */
async function sql(): Promise<RelationTable> {
  const { store } = await harness();
  return store.relations;
}

const stores: Array<[string, () => Promise<RelationTable> | RelationTable]> = [
  ["jsonl", jsonl],
  ["sql", sql],
];

for (const [name, table] of stores) {
  describe(`${name} relation table`, () => {
    test("a row is found from both of its ends", async () => {
      const relations = await table();
      const row = relation("blocks", ["acme/widgets", 1], ["other/repo", 2]);
      await relations.putWith(row);

      expect(await relations.touching("acme/widgets", 1)).toEqual([row]);
      expect(await relations.touching("other/repo", 2)).toEqual([row]);
      expect(await relations.touching("acme/widgets", 3)).toEqual([]);
    });

    test("adding the same row twice is the same row", async () => {
      const relations = await table();
      const row = relation("blocks", ["acme/widgets", 1], ["other/repo", 2]);
      await relations.putWith(row);
      const again = await relations.putWith({ ...row, createdAt: 9_999 });

      expect(again.id).toBe(row.id);
      // The first write stands: a second add is not a second relation.
      expect(again.createdAt).toBe(1_000);
      expect(await relations.touching("acme/widgets", 1)).toHaveLength(1);
      expect((await relations.get(row.id))?.createdAt).toBe(1_000);
    });

    test("the two kinds are different rows over the same numbers", async () => {
      const relations = await table();
      const blocks = relation("blocks", ["acme/widgets", 1], ["other/repo", 2]);
      const subtask = relation("subtask", ["acme/widgets", 1], ["other/repo", 2]);
      await relations.putWith(blocks);
      await relations.putWith(subtask);

      expect(blocks.id).not.toBe(subtask.id);
      expect((await relations.touching("acme/widgets", 1)).map((row) => row.kind)).toEqual([
        "blocks",
        "subtask",
      ]);
      expect(await relations.touching("other/repo", 2)).toHaveLength(2);
    });

    test("a withdrawn row is gone from both sides", async () => {
      const relations = await table();
      const row = relation("subtask", ["acme/widgets", 4], ["other/repo", 5]);
      await relations.putWith(row);
      await relations.deleteWith(row.id);

      expect(await relations.get(row.id)).toBeUndefined();
      expect(await relations.touching("acme/widgets", 4)).toEqual([]);
      expect(await relations.touching("other/repo", 5)).toEqual([]);
    });

    test("the id names both ends and the kind", async () => {
      expect(
        relationId(
          "subtask",
          { scope: "acme/widgets", number: 3 },
          { scope: "other/repo", number: 7 },
        ),
      ).toBe("subtask:acme/widgets#3>other/repo#7");

      const relations = await table();
      const row = relation("blocks", ["acme/widgets", 1], ["other/repo", 2]);
      await relations.putWith(row);
      expect(row.id).toBe("blocks:acme/widgets#1>other/repo#2");
      expect(await relations.get("blocks:acme/widgets#1>other/repo#2")).toEqual(row);
    });
  });
}

describe("the jsonl double's index", () => {
  test("is rebuilt from the log, so a reopen answers both ends", async () => {
    const dir = mkdtempSync(join(tmpdir(), "korrekt-relations-"));
    dirs.push(dir);
    const first = createJsonlStore({ dataDir: dir, lock: false });
    const row = relation("blocks", ["acme/widgets", 1], ["other/repo", 2]);
    await first.relations.putWith(row);
    await first.close();

    const second = createJsonlStore({ dataDir: dir, lock: false });
    open.push(second);
    expect(await second.relations.touching("other/repo", 2)).toEqual([row]);
  });
});
