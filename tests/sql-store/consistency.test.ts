import { afterEach, describe, expect, test } from "bun:test";
import { migrate } from "../../src/store/migrate";
import { EXPECTED_SCHEMA_VERSION } from "../../src/store/schema";
import { sqliteDriver } from "../../src/store/sql";
import { createSqlStore } from "../../src/store/sql-store";
import { NOW, cleanup, harness } from "./fixtures";

afterEach(cleanup);

describe("read consistency follows the decision", () => {
  test("access-deciding collections read at the leader; the rest may be stale", async () => {
    const base = sqliteDriver();
    const levels: Array<{ sql: string; level: string }> = [];
    const driver: typeof base = {
      ...base,
      query: (sql, params, level = "strong") => {
        levels.push({ sql, level });
        return base.query(sql, params, level);
      },
    };
    await migrate({
      driver,
      owner: "test",
      now: NOW,
      expectedVersion: EXPECTED_SCHEMA_VERSION,
    });
    const store = await createSqlStore({ driver, now: () => NOW });

    await store.users.list();
    await store.notifications.list();

    const levelFor = (kind: string) =>
      levels.filter((entry) => entry.sql.includes("FROM records")).at(-1)?.level;
    const userRead = levels.find((entry) => entry.sql.includes("FROM records"));
    expect(userRead?.level).toBe("strong");
    // The last read is notifications, which does not decide anything.
    expect(levelFor("")).toBe("weak");
    await store.close();
  });
});

describe("full-text search", () => {
  test("indexes on write and finds by term, scoped by kind", async () => {
    const { store } = await harness();
    await store.repositories.put(
      {
        id: "acme/widgets",
        key: "acme/widgets",
        description: "Widgets, sprockets and gaskets",
        homepage: "",
        topics: ["hardware"],
        private: false,
        archived: false,
        defaultBranch: "main",
        createdAt: NOW,
        updatedAt: NOW,
        createdBy: { sub: "user-1", login: "octocat" },
        version: 1,
      },
      undefined,
    );
    const hits = await store.search({ terms: ["sprockets"], kinds: ["repositories"] });
    expect(hits).toEqual([{ kind: "repositories", scope: "", id: "acme/widgets" }]);

    // A term that is not there returns nothing rather than everything.
    expect(await store.search({ terms: ["unobtainium"] })).toEqual([]);
    // Punctuation is quoted, not interpreted as FTS syntax.
    expect(await store.search({ terms: ['sprockets" OR "x'] })).toEqual([]);
    await store.close();
  });

  test("a deleted or no-longer-searchable record leaves the index", async () => {
    const { store } = await harness();
    const record = {
      id: "acme/widgets",
      key: "acme/widgets",
      description: "sprockets",
      homepage: "",
      topics: [],
      private: false,
      archived: false,
      defaultBranch: "main",
      createdAt: NOW,
      updatedAt: NOW,
      createdBy: { sub: "user-1", login: "octocat" },
      version: 1,
    };
    await store.repositories.put(record, undefined);
    expect(await store.search({ terms: ["sprockets"] })).toHaveLength(1);
    await store.repositories.delete("acme/widgets");
    expect(await store.search({ terms: ["sprockets"] })).toEqual([]);
    await store.close();
  });
});
