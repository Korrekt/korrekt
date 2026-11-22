import { describe, expect, test } from "bun:test";

import { SqlError, rqliteDriver, sqliteDriver } from "../src/store/sql";

describe("the bun:sqlite driver", () => {
  test("creates, reads and conditionally updates rows", async () => {
    const db = sqliteDriver();
    await db.exec(
      "CREATE TABLE t (id TEXT PRIMARY KEY, name TEXT NOT NULL, version INTEGER NOT NULL)",
    );
    const inserted = await db.execute("INSERT INTO t (id, name, version) VALUES (?, ?, ?)", [
      "one",
      "first",
      1,
    ]);
    expect(inserted.changes).toBe(1);

    const rows = await db.query<{ id: string; name: string }>("SELECT id, name FROM t");
    expect(rows).toEqual([{ id: "one", name: "first" }]);

    // Check-and-set: the update is the check, so a lost race reports zero changes
    // instead of overwriting somebody else's write.
    const won = await db.execute(
      "UPDATE t SET name = ?, version = version + 1 WHERE id = ? AND version = ?",
      ["second", "one", 1],
    );
    expect(won.changes).toBe(1);
    const lost = await db.execute("UPDATE t SET name = ? WHERE id = ? AND version = ?", [
      "third",
      "one",
      1,
    ]);
    expect(lost.changes).toBe(0);
    db.close();
  });

  test("a write can return rows through RETURNING", async () => {
    const db = sqliteDriver();
    await db.exec("CREATE TABLE counters (name TEXT PRIMARY KEY, value INTEGER NOT NULL)");
    const allocate = (name: string) =>
      db.executeRows<{ value: number }>(
        `INSERT INTO counters (name, value) VALUES (?, 1)
         ON CONFLICT(name) DO UPDATE SET value = counters.value + 1
         RETURNING value`,
        [name],
      );

    expect(await allocate("issue")).toEqual([{ value: 1 }]);
    expect(await allocate("issue")).toEqual([{ value: 2 }]);
    db.close();
  });

  test("a failing statement in a batch rolls the whole batch back", async () => {
    const db = sqliteDriver();
    await db.exec("CREATE TABLE t (id TEXT PRIMARY KEY)");
    await expect(
      db.batch([
        { sql: "INSERT INTO t (id) VALUES (?)", params: ["a"] },
        { sql: "INSERT INTO t (id) VALUES (?)", params: ["a"] },
      ]),
    ).rejects.toBeInstanceOf(SqlError);
    expect(await db.query("SELECT id FROM t")).toEqual([]);
    db.close();
  });
});

describe("the rqlite driver", () => {
  function respond(answer: unknown, status = 200): typeof fetch {
    return (async () =>
      new Response(JSON.stringify(answer), {
        status,
        headers: { "content-type": "application/json" },
      })) as unknown as typeof fetch;
  }

  test("maps columns and values into objects", async () => {
    const db = rqliteDriver({
      url: "http://rqlite:4001",
      fetchImpl: respond({
        results: [
          {
            columns: ["id", "name"],
            types: ["text", "text"],
            values: [
              ["a", "x"],
              ["b", "y"],
            ],
          },
        ],
      }),
    });
    expect(await db.query("SELECT id, name FROM t")).toEqual([
      { id: "a", name: "x" },
      { id: "b", name: "y" },
    ]);
  });

  test("reads at the requested consistency level", async () => {
    const seen: string[] = [];
    const fetchImpl = (async (input: Parameters<typeof fetch>[0]) => {
      seen.push(String(input));
      return new Response(JSON.stringify({ results: [{ columns: [], values: [] }] }), {
        status: 200,
      });
    }) as unknown as typeof fetch;
    const db = rqliteDriver({ url: "http://rqlite:4001", fetchImpl });
    await db.query("SELECT 1");
    await db.query("SELECT 1", [], "weak");
    expect(seen[0]).toContain("level=strong");
    expect(seen[1]).toContain("level=weak");
  });

  test("sends a batch as one transaction request", async () => {
    let body = "";
    let url = "";
    const fetchImpl = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      url = String(input);
      body = String(init?.body ?? "");
      return new Response(
        JSON.stringify({ results: [{ rows_affected: 1 }, { rows_affected: 2 }] }),
        { status: 200 },
      );
    }) as unknown as typeof fetch;
    const db = rqliteDriver({ url: "http://rqlite:4001", fetchImpl });
    const results = await db.batch([
      { sql: "UPDATE a SET x = ?", params: [1] },
      { sql: "INSERT INTO b (y) VALUES (?)", params: ["z"] },
    ]);
    expect(url).toContain("transaction=true");
    expect(JSON.parse(body)).toEqual([
      ["UPDATE a SET x = ?", 1],
      ["INSERT INTO b (y) VALUES (?)", "z"],
    ]);
    expect(results.map((result) => result.changes)).toEqual([1, 2]);
  });

  test("reads the insert id under either rqlite field name", async () => {
    const modern = rqliteDriver({
      url: "http://rqlite:4001",
      fetchImpl: respond({ results: [{ rows_affected: 1, last_insert_id: 42 }] }),
    });
    expect((await modern.execute("INSERT INTO t (id) VALUES (?)", ["a"])).lastInsertRowid).toBe(42);

    const older = rqliteDriver({
      url: "http://rqlite:4001",
      fetchImpl: respond({ results: [{ rows_affected: 1, last_insert_rowid: 7 }] }),
    });
    expect((await older.execute("INSERT INTO t (id) VALUES (?)", ["a"])).lastInsertRowid).toBe(7);
  });

  test("a write with RETURNING goes to the unified endpoint, not the read one", async () => {
    let url = "";
    let body = "";
    const fetchImpl = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      url = String(input);
      body = String(init?.body ?? "");
      return new Response(
        JSON.stringify({
          results: [{ columns: ["value"], types: ["integer"], values: [[3]] }],
        }),
        { status: 200 },
      );
    }) as unknown as typeof fetch;
    const db = rqliteDriver({ url: "http://rqlite:4001", fetchImpl });

    const rows = await db.executeRows<{ value: number }>(
      "INSERT INTO counters (name, value) VALUES (?, 1) RETURNING value",
      ["issue"],
    );
    expect(rows).toEqual([{ value: 3 }]);
    expect(url).toContain("/db/request");
    expect(url).not.toContain("/db/query");
    expect(JSON.parse(body)).toEqual([
      ["INSERT INTO counters (name, value) VALUES (?, 1) RETURNING value", "issue"],
    ]);
  });

  test("a per-statement error is raised, not returned", async () => {
    const db = rqliteDriver({
      url: "http://rqlite:4001",
      fetchImpl: respond({ results: [{ error: "UNIQUE constraint failed" }] }),
    });
    await expect(db.execute("INSERT INTO t (id) VALUES (?)", ["a"])).rejects.toBeInstanceOf(
      SqlError,
    );
  });

  test("a leader change is a failed write, not a silent retry", async () => {
    const db = rqliteDriver({
      url: "http://rqlite:4001",
      fetchImpl: respond({ error: "no leader" }, 503),
    });
    await expect(db.execute("INSERT INTO t (id) VALUES (?)", ["a"])).rejects.toBeInstanceOf(
      SqlError,
    );
  });
});
