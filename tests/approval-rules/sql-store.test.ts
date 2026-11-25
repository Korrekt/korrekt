import { describe, expect, test } from "bun:test";

import { createApprovalRuleStore } from "../../src/policy/approval-rules";
import { loadMigrations, migrate } from "../../src/store/migrate";
import { sqliteDriver } from "../../src/store/sql";
import { BASE, HEAD, NOW, satisfaction } from "./fixtures";

describe("the SQL store", () => {
  async function harness() {
    const driver = sqliteDriver();
    // Only this track's migrations: other tracks add their own numbered files and
    // the parent raises the schema version after merging them.
    const migrations = loadMigrations().filter((migration) => migration.version <= 2);
    await migrate({
      driver,
      owner: "test",
      now: NOW,
      expectedVersion: 2,
      migrations,
      waitMs: 100,
    });
    const store = createApprovalRuleStore({ driver, now: () => NOW });
    return { driver, store };
  }

  test("round-trips rules, approvers and moves a capacity", async () => {
    const { driver, store } = await harness();
    try {
      const written = await store.replaceRules("acme/widgets", {
        floor: 2,
        rules: [
          {
            id: "frontend",
            pattern: "tofu/frontend",
            mode: "path",
            count: 1,
            approvers: [
              { kind: "team", subject: "acme/frontend" },
              { kind: "user", subject: "lena" },
            ],
          },
        ],
      });

      expect(written).toHaveLength(2);
      expect(written.find((item) => item.mode === "floor")?.count).toBe(2);
      const frontend = written.find((item) => item.id === "frontend");
      expect(frontend).toMatchObject({ pattern: "tofu/frontend", count: 1 });
      expect(frontend?.approvers).toHaveLength(2);

      await store.putSatisfaction(
        satisfaction({ approver: "alice", capacity: "rule:frontend", ruleId: "frontend" }),
      );
      await store.putSatisfaction(
        satisfaction({ approver: "alice", capacity: "floor", ruleId: undefined }),
      );
      const rows = await store.listSatisfactions("acme/widgets", 7);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ approver: "alice", capacity: "floor" });

      expect(await store.dismissSatisfactions("acme/widgets", 7, ["rule:frontend"])).toBe(0);
      await store.putSatisfaction(
        satisfaction({ approver: "alice", capacity: "rule:frontend", ruleId: "frontend" }),
      );
      expect(await store.dismissSatisfactions("acme/widgets", 7, ["rule:frontend"])).toBe(1);
      expect(await store.listSatisfactions("acme/widgets", 7)).toEqual([]);

      await store.putSatisfaction(
        satisfaction({
          approver: "carl",
          capacity: "rule:frontend",
          ruleId: "frontend",
          headSha: BASE,
        }),
      );
      expect(await store.carrySatisfactions("acme/widgets", 7, HEAD)).toBe(1);
      expect((await store.listSatisfactions("acme/widgets", 7))[0]?.headSha).toBe(HEAD);

      await store.deleteRules("acme/widgets");
      expect(await store.loadRules("acme/widgets")).toEqual([]);
    } finally {
      driver.close();
    }
  });
});
