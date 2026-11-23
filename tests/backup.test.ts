/**
 * Backup is a snapshot plus a manifest; restore is verification plus a version gate.
 * Both halves are tested here without a container, because the failure that matters is
 * "this snapshot is not what it claims" rather than "the cluster is up".
 */

import { afterEach, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { EXPECTED_SCHEMA_VERSION } from "../src/store/schema";
import {
  SnapshotError,
  autoRestoreConfig,
  fetchSnapshot,
  loadSnapshot,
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

  test("asks for a snapshot that can be opened read-only", async () => {
    let seen = "";
    const fake = (async (input: string | URL | Request) => {
      seen = String(input);
      return new Response(snapshotFile(), { status: 200 });
    }) as unknown as typeof fetch;
    await fetchSnapshot("http://rqlite:4001/", fake);
    // rqlite's default copy is WAL mode, which a read-only mount cannot open.
    expect(seen).toBe("http://rqlite:4001/db/backup?level=strong&fmt=delete");
  });

  test("a store that has never been written to says so", async () => {
    const closed = (async () =>
      new Response("store not open", { status: 400 })) as unknown as typeof fetch;
    await expect(fetchSnapshot("http://rqlite:4001", closed)).rejects.toThrow("400 store not open");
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

  test("reads a WAL snapshot from a directory it cannot write to", () => {
    const source = dir("korrekt-wal-src");
    const file = join(source, "store.db");
    const db = new Database(file, { create: true });
    db.exec("PRAGMA journal_mode = WAL");
    db.exec(
      "CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, name TEXT, applied_at INTEGER)",
    );
    db.prepare("INSERT INTO schema_migrations VALUES (?, ?, ?)").run(
      EXPECTED_SCHEMA_VERSION,
      "0001-init.sql",
      NOW,
    );
    db.close();

    // A WAL database needs a -shm file beside it to open read-only; a mount without write
    // access cannot provide one, so the schema must be read from a copy.
    chmodSync(source, 0o555);
    try {
      expect(snapshotSchema(file)).toBe(EXPECTED_SCHEMA_VERSION);
    } finally {
      chmodSync(source, 0o755);
    }
  });

  test("refuses a directory with no manifest", () => {
    expect(() =>
      verifySnapshot(dir("korrekt-empty"), EXPECTED_SCHEMA_VERSION, snapshotSchema),
    ).toThrow("no manifest");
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

describe("loading a snapshot into a fresh node", () => {
  test("uploads the SQLite file itself to /db/load", async () => {
    const bytes = snapshotFile();
    let seen: { url: string; method?: string; contentType: string | null; body: unknown } | null =
      null;
    const fake = (async (input: string | URL | Request, init?: RequestInit) => {
      seen = {
        url: String(input),
        ...(init?.method ? { method: init.method } : {}),
        contentType: new Headers(init?.headers).get("content-type"),
        body: init?.body,
      };
      return new Response("", { status: 200 });
    }) as unknown as typeof fetch;

    await loadSnapshot("http://restore-rqlite:4001/", bytes, fake);

    expect(seen).toMatchObject({
      url: "http://restore-rqlite:4001/db/load",
      method: "POST",
      contentType: "application/octet-stream",
    });
    // The exact array is uploaded: re-encoding a snapshot is how a restore corrupts one.
    expect(seen!.body).toBe(bytes);
  });

  test("reports a refused load instead of pretending it worked", async () => {
    const fake = (async () =>
      new Response("data already loaded", { status: 409 })) as unknown as typeof fetch;
    await expect(loadSnapshot("http://rqlite:4001", snapshotFile(), fake)).rejects.toThrow(
      "load failed: 409",
    );
  });

  test("waits for a node that is not ready yet, then loads", async () => {
    let calls = 0;
    const fake = (async () => {
      calls += 1;
      return calls < 3
        ? new Response("store not ready", { status: 500 })
        : new Response("", { status: 200 });
    }) as unknown as typeof fetch;
    await loadSnapshot("http://rqlite:4001", snapshotFile(), fake, { delayMs: 1 });
    expect(calls).toBe(3);
  });
});
