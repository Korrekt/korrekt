/**
 * Backup is a snapshot plus a manifest; restore is verification plus a version gate.
 * Both halves are tested here without a container, because the failure that matters is
 * "this snapshot is not what it claims" rather than "the cluster is up".
 */

import { afterEach, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { EXPECTED_SCHEMA_VERSION } from "../src/store/schema";
import {
  SnapshotError,
  autoRestoreConfig,
  fetchSnapshot,
  snapshotSchema,
  verifySnapshot,
  writeSnapshot,
} from "../src/store/snapshot";

const dirs: string[] = [];
const NOW = 1_700_000_000;

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function dir(prefix: string): string {
  const path = mkdtempSync(join(tmpdir(), `${prefix}-`));
  dirs.push(path);
  return path;
}

/** A real SQLite file, because the point is that the snapshot is one. */
function snapshotFile(version = EXPECTED_SCHEMA_VERSION): Uint8Array {
  const path = join(dir("korrekt-snapshot-src"), "store.db");
  const db = new Database(path, { create: true });
  db.exec(
    "CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, name TEXT, applied_at INTEGER)",
  );
  db.prepare("INSERT INTO schema_migrations VALUES (?, ?, ?)").run(version, "0001-init.sql", NOW);
  db.close();
  return new Uint8Array(readFileSync(path));
}

describe("taking a snapshot", () => {
  test("writes the file and a manifest that names it", async () => {
    const out = dir("korrekt-backup");
    const bytes = snapshotFile();
    const manifest = writeSnapshot(out, bytes, "http://rqlite:4001");
    expect(manifest.files).toHaveLength(1);
    expect(manifest.files[0]?.size).toBe(bytes.length);
    expect(readFileSync(join(out, "store.db")).length).toBe(bytes.length);
    expect(JSON.parse(readFileSync(join(out, "manifest.json"), "utf8"))).toMatchObject({
      version: 2,
      store: "http://rqlite:4001",
    });
  });

  test("an answer that is not a database is refused", async () => {
    const notADatabase = (async () =>
      new Response("store not open", { status: 200 })) as unknown as typeof fetch;
    await expect(fetchSnapshot("http://rqlite:4001", notADatabase)).rejects.toBeInstanceOf(
      SnapshotError,
    );
  });

  test("a store that has never been written to says so", async () => {
    const closed = (async () =>
      new Response("store not open", { status: 400 })) as unknown as typeof fetch;
    await expect(fetchSnapshot("http://rqlite:4001", closed)).rejects.toThrow(
      "400 store not open",
    );
  });
});

describe("verifying a snapshot", () => {
  test("accepts an intact one and reports its schema", () => {
    const from = dir("korrekt-backup");
    writeSnapshot(from, snapshotFile(), "http://rqlite:4001");
    const verified = verifySnapshot(from, EXPECTED_SCHEMA_VERSION, snapshotSchema);
    expect(verified.schema).toBe(EXPECTED_SCHEMA_VERSION);
  });

  test("refuses a changed file", () => {
    const from = dir("korrekt-backup");
    writeSnapshot(from, snapshotFile(), "http://rqlite:4001");
    // Same size, different bytes: the checksum is what must catch it, not the length.
    const bytes = new Uint8Array(readFileSync(join(from, "store.db")));
    bytes[bytes.length - 1] = (bytes[bytes.length - 1] ?? 0) ^ 0xff;
    writeFileSync(join(from, "store.db"), bytes);
    expect(() => verifySnapshot(from, EXPECTED_SCHEMA_VERSION, snapshotSchema)).toThrow(
      "does not match its checksum",
    );
  });

  test("refuses a schema this binary does not speak", () => {
    const from = dir("korrekt-backup");
    writeSnapshot(from, snapshotFile(EXPECTED_SCHEMA_VERSION + 1), "http://rqlite:4001");
    expect(() => verifySnapshot(from, EXPECTED_SCHEMA_VERSION, snapshotSchema)).toThrow(
      /holds schema/,
    );
  });

  test("refuses a directory with no manifest", () => {
    expect(() => verifySnapshot(dir("korrekt-empty"), EXPECTED_SCHEMA_VERSION, snapshotSchema)).toThrow(
      "no manifest",
    );
  });
});

describe("the auto-restore document", () => {
  test("names the snapshot inside the bucket, not the bucket twice", () => {
    const config = autoRestoreConfig("s3://korrekt-backups/korrekt/store.db");
    expect(config).toMatchObject({
      version: 1,
      type: "s3",
      sub: { bucket: "$BUCKET_NAME", path: "korrekt/store.db" },
    });
  });
});
