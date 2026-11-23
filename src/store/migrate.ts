/**
 * Migrations (0007 store-4).
 *
 * Files are ordered SQL, applied on boot by whichever replica wins a lock in the store.
 * After applying, the process compares the stored version with the one its own binary
 * expects and refuses to serve on a mismatch: a half-rolled-out deploy stops rather than
 * writing through a schema it does not understand.
 *
 * Triggers are deliberately absent from the schema — FTS5 is maintained by the write path
 * (0023) — which keeps each file splittable into plain statements without a SQL parser.
 */

import { readdirSync, readFileSync } from "node:fs";

import { SqlError, type SqlDriver } from "./sql";

export interface Migration {
  version: number;
  name: string;
  statements: string[];
}

export class SchemaMismatchError extends Error {
  constructor(
    readonly expected: number,
    readonly found: number,
  ) {
    super(
      `this binary speaks schema ${expected} and the store holds ${found}. ` +
        "Refusing to serve: finish the rollout with the binary that matches, or " +
        "start the new version and let its migration run.",
    );
    this.name = "SchemaMismatchError";
  }
}

export class MigrationLockedError extends Error {
  constructor(readonly holder: string) {
    super(`another replica (${holder}) holds the migration lock`);
    this.name = "MigrationLockedError";
  }
}

/**
 * Splits a file into statements on top-level semicolons. Quotes and line comments are
 * tracked; nothing else needs to be, because the schema has no triggers or compound
 * statements.
 */
export function splitSql(source: string): string[] {
  const statements: string[] = [];
  let current = "";
  let quote: "'" | '"' | null = null;
  let lineComment = false;
  /**
   * Whether the chunk so far holds anything a database could run. A file that is only
   * comments — or a comment after the last statement — is not a statement: passing it on
   * would ask rqlite to execute a comment, and a migration file that explains itself
   * without changing the schema must still be a valid migration.
   */
  let significant = false;

  for (let index = 0; index < source.length; index += 1) {
    const char = source[index] ?? "";
    const next = source[index + 1] ?? "";

    if (lineComment) {
      current += char;
      if (char === "\n") lineComment = false;
      continue;
    }
    if (quote) {
      current += char;
      significant = true;
      if (char === quote) {
        // SQL escapes a quote by doubling it; the second one closes and reopens.
        if (next === quote) {
          current += next;
          index += 1;
        } else {
          quote = null;
        }
      }
      continue;
    }
    if (char === "-" && next === "-") {
      lineComment = true;
      current += char;
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      current += char;
      significant = true;
      continue;
    }
    if (char === ";") {
      if (significant) statements.push(current.trim());
      current = "";
      significant = false;
      continue;
    }
    if (char.trim() !== "") significant = true;
    current += char;
  }
  if (significant) statements.push(current.trim());
  return statements;
}

export function loadMigrations(dir = new URL("./schema/", import.meta.url)): Migration[] {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  const migrations: Migration[] = [];
  for (const name of names.filter((entry) => entry.endsWith(".sql")).sort()) {
    const match = /^(\d{4})-([a-z0-9-]+)\.sql$/.exec(name);
    if (!match) continue;
    const version = Number(match[1]);
    const body = readFileSync(new URL(name, dir), "utf8");
    migrations.push({ version, name, statements: splitSql(body) });
  }
  migrations.sort((left, right) => left.version - right.version);
  return migrations;
}

const LOCK_TABLE = `CREATE TABLE IF NOT EXISTS schema_lock (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  holder TEXT NOT NULL,
  expires_at INTEGER NOT NULL
)`;

const VERSION_TABLE = `CREATE TABLE IF NOT EXISTS schema_migrations (
  version INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  applied_at INTEGER NOT NULL
)`;

export async function schemaVersion(driver: SqlDriver): Promise<number> {
  try {
    const rows = await driver.query<{ version: number | null }>(
      "SELECT MAX(version) AS version FROM schema_migrations",
    );
    return Number(rows[0]?.version ?? 0);
  } catch (error) {
    // A store with no tables at all has never been migrated. Anything else is a real
    // failure and must not look like "version zero, go ahead".
    if (error instanceof SqlError && /no such table/i.test(error.message)) return 0;
    throw error;
  }
}

export interface MigrateOptions {
  driver: SqlDriver;
  owner: string;
  now: number;
  /** Milliseconds; injectable so the wait loop is testable. Defaults to the wall clock. */
  clock?: () => number;
  expectedVersion: number;
  migrations?: Migration[];
  /** How long the lock is held before another replica may take it over. */
  lockSeconds?: number;
  /** How long to wait for another replica's lock before giving up. */
  waitMs?: number;
}

export interface MigrateOutcome {
  version: number;
  applied: number[];
}

async function acquire(driver: SqlDriver, owner: string, now: number, seconds: number) {
  const result = await driver.execute(
    `INSERT INTO schema_lock (id, holder, expires_at) VALUES (1, ?, ?)
     ON CONFLICT(id) DO UPDATE SET holder = excluded.holder, expires_at = excluded.expires_at
     WHERE schema_lock.expires_at < ?`,
    [owner, now + seconds, now],
  );
  return result.changes === 1;
}

/**
 * Applies every pending migration, then enforces the version gate. Idempotent: a second
 * replica finds nothing to apply and only checks the gate.
 */
export async function migrate(options: MigrateOptions): Promise<MigrateOutcome> {
  const { driver, owner, now, expectedVersion } = options;
  const migrations = (options.migrations ?? loadMigrations()).filter(
    (migration) => migration.version <= expectedVersion,
  );
  // A hole in the sequence means a migration file is missing from this image, and the
  // store would silently skip its tables. That is the same class of failure as a version
  // mismatch, so it stops the same way.
  for (let version = 1; version <= expectedVersion; version += 1) {
    if (!migrations.some((migration) => migration.version === version)) {
      throw new SchemaMismatchError(expectedVersion, version - 1);
    }
  }
  const clock = options.clock ?? Date.now;
  const lockSeconds = options.lockSeconds ?? 30;
  const waitMs = options.waitMs ?? 15_000;
  const deadline = clock() + waitMs;

  await driver.exec(LOCK_TABLE);
  await driver.exec(VERSION_TABLE);

  let haveLock = await acquire(driver, owner, now, lockSeconds);
  while (!haveLock) {
    const rows = await driver.query<{ holder: string; expires_at: number }>(
      "SELECT holder, expires_at FROM schema_lock WHERE id = 1",
    );
    const holder = rows[0];
    // CI and single-replica deployments should not wait a quarter of a minute to be told
    // that somebody else is migrating; the caller decides what to do with the error.
    if (!holder || clock() > deadline) {
      throw new MigrationLockedError(holder?.holder ?? "unknown");
    }
    await Bun.sleep(20);
    haveLock = await acquire(driver, owner, Math.floor(clock() / 1000), lockSeconds);
  }

  try {
    const current = await schemaVersion(driver);
    if (current > expectedVersion) throw new SchemaMismatchError(expectedVersion, current);

    const applied: number[] = [];
    for (const migration of migrations) {
      if (migration.version <= current) continue;
      await driver.batch([
        ...migration.statements.map((sql) => ({ sql })),
        {
          sql: "INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)",
          params: [migration.version, migration.name, now],
        },
      ]);
      applied.push(migration.version);
    }

    const after = await schemaVersion(driver);
    if (after !== expectedVersion) throw new SchemaMismatchError(expectedVersion, after);
    return { version: after, applied };
  } finally {
    await driver.execute("DELETE FROM schema_lock WHERE id = 1 AND holder = ?", [owner]);
  }
}
