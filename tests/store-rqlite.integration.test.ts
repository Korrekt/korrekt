/**
 * The store against a real rqlite, opt-in with KORREKT_INTEGRATION=1.
 *
 * The unit tests run on `bun:sqlite`, which cannot prove the things that only rqlite
 * decides: that a multi-statement request is one transaction, that a query at `strong`
 * consistency is answered by the leader, that FTS5 (including the trigram tokenizer and
 * JSON1, which the issue index needs) is compiled into the published image, and that a
 * snapshot is a SQLite file we could restore from.
 */

import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { migrate, schemaVersion } from "../src/store/migrate";
import { rqliteDriver } from "../src/store/sql";
import { createSqlStore } from "../src/store/sql-store";
import { EXPECTED_SCHEMA_VERSION } from "../src/store/schema";
import type { RepositoryMeta } from "../src/store/types";

const enabled = process.env.KORREKT_INTEGRATION === "1";
const PORT = 14_011;
const URL = `http://127.0.0.1:${PORT}`;
const CONTAINER = "korrekt-integration-rqlite";
const NOW = 1_700_000_000;

let started = false;

async function docker(...args: string[]): Promise<number> {
  const child = Bun.spawn(["docker", ...args], { stdout: "ignore", stderr: "ignore" });
  return await child.exited;
}

/**
 * Readiness is "a write has landed", not "the HTTP port answers".
 *
 * Verified against the pinned image: `/status` and `SELECT 1` both succeed while the
 * leader is still being elected (every query is a 503), and `/db/backup` answers
 * `400 store not open` until the first log entry has been applied. A probe write is the
 * only signal that the store can actually do what the tests are about to ask.
 */
async function waitForLeader(): Promise<void> {
  for (let attempt = 0; attempt < 120; attempt += 1) {
    try {
      const response = await fetch(`${URL}/db/execute`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify([["CREATE TABLE IF NOT EXISTS integration_probe (id INTEGER)"]]),
      });
      // rqlite reports a not-yet-open store two ways, both with an empty result list:
      // `{"results":[],"error":"store not open"}` and a 503 whose body is
      // `{"error":"leader not found"}`. `response.ok` alone would call either "ready".
      const answer = (await response.json()) as {
        results?: Array<{ error?: string }>;
        error?: string;
      };
      if (response.ok && !answer.error && !answer.results?.[0]?.error) return;
    } catch {
      // not listening yet
    }
    await Bun.sleep(250);
  }
  throw new Error("rqlite did not become ready");
}

function repo(key: string): RepositoryMeta {
  return {
    id: key,
    key,
    description: "",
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
}

describe.skipIf(!enabled)("the store on a real rqlite", () => {
  beforeAll(async () => {
    await docker("rm", "-f", CONTAINER);
    const run = await docker(
      "run",
      "-d",
      "--name",
      CONTAINER,
      "-p",
      `${PORT}:4001`,
      "rqlite/rqlite:10.7.4",
    );
    if (run !== 0) throw new Error("could not start the rqlite image");
    await waitForLeader();
    started = true;
  }, 60_000);

  afterAll(async () => {
    if (started) await docker("rm", "-f", CONTAINER);
  });

  test("migrates, writes, allocates and conflicts", async () => {
    const driver = rqliteDriver({ url: URL });
    const outcome = await migrate({
      driver,
      owner: "integration",
      now: NOW,
      expectedVersion: EXPECTED_SCHEMA_VERSION,
    });
    expect(outcome.version).toBe(EXPECTED_SCHEMA_VERSION);
    expect(await schemaVersion(driver)).toBe(EXPECTED_SCHEMA_VERSION);

    const store = await createSqlStore({ driver, now: () => NOW });
    await store.repositories.put(repo("acme/widgets"), 0);
    expect((await store.repositories.get("acme/widgets"))?.key).toBe("acme/widgets");

    const has = await store.repositories.has("acme/widgets");
    expect(has).toBe(true);

    // A duplicate insert is a conflict, and the compare-and-set update is the check.
    await expect(store.repositories.put(repo("acme/widgets"), 0)).rejects.toThrow();
    await expect(
      store.repositories.put({ ...repo("acme/widgets"), version: 2 }, 5),
    ).rejects.toThrow();

    const bucket = store.repo("acme/widgets");
    expect(await bucket.allocate("issue")).toBe(1);
    expect(await bucket.allocate("issue")).toBe(2);
    await store.close();
  }, 30_000);

  test("a snapshot is a SQLite file with the data in it", async () => {
    const response = await fetch(`${URL}/db/backup?level=strong`);
    expect(response.status).toBe(200);
    const bytes = new Uint8Array(await response.arrayBuffer());
    expect(new TextDecoder().decode(bytes.slice(0, 15))).toBe("SQLite format 3");
    expect(bytes.byteLength).toBeGreaterThan(1024);
  }, 30_000);

  test("FTS5 is available in the pinned image", async () => {
    const driver = rqliteDriver({ url: URL });
    await driver.exec("CREATE VIRTUAL TABLE fts_probe USING fts5(title, body)");
    await driver.execute("INSERT INTO fts_probe (title, body) VALUES (?, ?)", ["hello", "world"]);
    const rows = await driver.query<{ title: string }>(
      "SELECT title FROM fts_probe WHERE fts_probe MATCH ?",
      ["hello"],
    );
    expect(rows).toEqual([{ title: "hello" }]);
    await driver.exec("DROP TABLE fts_probe");
  }, 30_000);

  test("the pinned image carries the trigram tokenizer and JSON1", async () => {
    const driver = rqliteDriver({ url: URL });
    await driver.exec("CREATE VIRTUAL TABLE ngram_probe USING fts5(text, tokenize = 'trigram')");
    await driver.execute("INSERT INTO ngram_probe (text) VALUES (?)", ["The needle is here"]);
    // Substring, not word prefix: the issue index (0070) is built on this answer.
    const rows = await driver.query<{ text: string }>(
      "SELECT text FROM ngram_probe WHERE ngram_probe MATCH ?",
      ['"eedl"'],
    );
    expect(rows).toEqual([{ text: "The needle is here" }]);

    const json = await driver.query<{ value: number }>(
      `SELECT json_extract('{"a":7}', '$.a') AS value`,
    );
    expect(Number(json[0]?.value)).toBe(7);

    // Migration 0011 indexes a document field. An expression index is what turns "how
    // many comments does each of these subjects hold" from a scan of every comment into a
    // lookup, and a partial one is only usable if the planner can prove its predicate.
    await driver.exec("CREATE TABLE index_probe (scope TEXT NOT NULL, doc TEXT NOT NULL)");
    await driver.exec(
      `CREATE INDEX index_probe_subject
         ON index_probe (scope, json_extract(doc, '$.subject'))
         WHERE scope = 'x'`,
    );
    const plan = await driver.query<{ detail: string }>(
      `EXPLAIN QUERY PLAN
       SELECT doc FROM index_probe
        WHERE scope = 'x' AND json_extract(doc, '$.subject') = '1'`,
    );
    expect(plan.map((row) => row.detail).join(" ")).toContain("index_probe_subject");
    await driver.exec("DROP TABLE index_probe");

    await driver.exec("DROP TABLE ngram_probe");
  }, 30_000);
});
