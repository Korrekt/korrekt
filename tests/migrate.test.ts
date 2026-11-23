import { describe, expect, test } from "bun:test";

import {
  MigrationLockedError,
  SchemaMismatchError,
  migrate,
  schemaVersion,
  splitSql,
  type Migration,
} from "../src/store/migrate";
import { sqliteDriver } from "../src/store/sql";

const NOW = 1_700_000_000;

const MIGRATIONS: Migration[] = [
  {
    version: 1,
    name: "0001-init.sql",
    statements: ["CREATE TABLE t (id TEXT PRIMARY KEY, note TEXT NOT NULL)"],
  },
  {
    version: 2,
    name: "0002-add-column.sql",
    statements: ["ALTER TABLE t ADD COLUMN seen INTEGER NOT NULL DEFAULT 0"],
  },
];

describe("migration files", () => {
  test("splits on top-level semicolons, keeping quoted ones", () => {
    const sql = [
      "CREATE TABLE a (id TEXT);",
      "-- a comment; with a semicolon",
      "INSERT INTO a (id) VALUES ('x;y');",
      'INSERT INTO a (id) VALUES ("semi;colon");',
    ].join("\n");
    expect(splitSql(sql)).toEqual([
      "CREATE TABLE a (id TEXT)",
      "-- a comment; with a semicolon\nINSERT INTO a (id) VALUES ('x;y')",
      'INSERT INTO a (id) VALUES ("semi;colon")',
    ]);
  });

  test("a file of comments, or a trailing comment, is not a statement", () => {
    // A migration that only explains itself keeps the sequence valid without asking the
    // store to execute prose.
    expect(splitSql("-- only an explanation\n")).toEqual([]);
    expect(splitSql("SELECT 1;\n-- and why\n")).toEqual(["SELECT 1"]);
  });
});

describe("migrations", () => {
  test("applies in order and is idempotent", async () => {
    const driver = sqliteDriver();
    const first = await migrate({
      driver,
      owner: "replica-a",
      now: NOW,
      expectedVersion: 2,
      migrations: MIGRATIONS,
      waitMs: 100,
    });
    expect(first).toEqual({ version: 2, applied: [1, 2] });
    expect(await schemaVersion(driver)).toBe(2);

    const second = await migrate({
      driver,
      owner: "replica-b",
      now: NOW + 1,
      expectedVersion: 2,
      migrations: MIGRATIONS,
      waitMs: 100,
    });
    expect(second.applied).toEqual([]);
    driver.close();
  });

  test("refuses a store newer than the binary", async () => {
    const driver = sqliteDriver();
    await migrate({
      driver,
      owner: "a",
      now: NOW,
      expectedVersion: 2,
      migrations: MIGRATIONS,
      waitMs: 100,
    });
    await expect(
      migrate({
        driver,
        owner: "b",
        now: NOW + 1,
        expectedVersion: 1,
        migrations: MIGRATIONS,
        waitMs: 100,
      }),
    ).rejects.toBeInstanceOf(SchemaMismatchError);
    driver.close();
  });

  test("refuses to serve when a migration is missing from this binary", async () => {
    const driver = sqliteDriver();
    await migrate({
      driver,
      owner: "a",
      now: NOW,
      expectedVersion: 1,
      migrations: MIGRATIONS,
      waitMs: 100,
    });
    // The binary claims schema 2 but ships only migration 1: the gate is what catches a
    // truncated image rather than serving with a column that does not exist.
    await expect(
      migrate({
        driver,
        owner: "b",
        now: NOW + 1,
        expectedVersion: 2,
        migrations: MIGRATIONS.slice(0, 1),
        waitMs: 100,
      }),
    ).rejects.toBeInstanceOf(SchemaMismatchError);
    driver.close();
  });

  test("a missing migration file stops the boot instead of skipping its tables", async () => {
    const driver = sqliteDriver();
    // Version 2 is expected but its file is absent: applying 1 and 3 would leave the
    // store without whatever 2 created, and nothing would say so later.
    await expect(
      migrate({
        driver,
        owner: "a",
        now: NOW,
        expectedVersion: 3,
        migrations: [
          MIGRATIONS[0] as Migration,
          { version: 3, name: "0003-later.sql", statements: ["SELECT 1"] },
        ],
        waitMs: 100,
      }),
    ).rejects.toBeInstanceOf(SchemaMismatchError);
    driver.close();
  });

  test("a held lock is reported rather than waited on forever", async () => {
    const driver = sqliteDriver();
    await migrate({
      driver,
      owner: "a",
      now: NOW,
      expectedVersion: 1,
      migrations: MIGRATIONS,
      waitMs: 100,
    });
    await driver.execute("INSERT INTO schema_lock (id, holder, expires_at) VALUES (1, ?, ?)", [
      "other",
      Math.floor(Date.now() / 1000) + 3600,
    ]);
    await expect(
      migrate({
        driver,
        owner: "b",
        now: NOW,
        expectedVersion: 2,
        migrations: MIGRATIONS,
        waitMs: 50,
      }),
    ).rejects.toBeInstanceOf(MigrationLockedError);
    driver.close();
  });
});
