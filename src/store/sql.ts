/**
 * The SQL layer under the store (0007).
 *
 * rqlite is SQLite behind Raft: one leader accepts writes, and every node can answer
 * reads at some consistency. There are no interactive transactions across requests, so
 * multi-statement atomicity is expressed as one request: rqlite runs a request's
 * statements in a single transaction, which is exactly the shape a mutation plus its
 * audit record needs (0038).
 *
 * Tests run the same interface over `bun:sqlite`, so repository code is written once.
 */

import { Database } from "bun:sqlite";

export type SqlValue = string | number | null | Uint8Array;

export type SqlParams = ReadonlyArray<SqlValue>;

export interface SqlStatement {
  sql: string;
  params?: SqlParams;
}

export interface SqlResult {
  changes: number;
  lastInsertRowid: number;
}

/** How fresh a read must be. Security-relevant reads use `strong` (0007 store-5). */
export type ReadLevel = "strong" | "weak" | "none";

export interface SqlDriver {
  query<T>(sql: string, params?: SqlParams, level?: ReadLevel): Promise<T[]>;
  execute(sql: string, params?: SqlParams): Promise<SqlResult>;
  /**
   * A write that returns rows, such as `INSERT ... RETURNING`. rqlite's `/db/query`
   * endpoint refuses writes, so this must not be expressed through `query` even
   * though the SQL looks like a SELECT at the end.
   */
  executeRows<T>(sql: string, params?: SqlParams): Promise<T[]>;
  /** Every statement in one request, therefore one transaction. */
  batch(statements: ReadonlyArray<SqlStatement>): Promise<SqlResult[]>;
  exec(sql: string): Promise<void>;
  close(): void;
}

/**
 * Waits until the store answers, then returns.
 *
 * A replica that starts while the cluster is electing a leader, or before DNS for the
 * store exists, will fail every query for a moment. Exiting on the first failure turns a
 * rolling restart into an outage, so boot waits; if the store never answers, the caller
 * decides what a permanent failure means (here: refuse to serve).
 */
export async function waitForStore(
  driver: SqlDriver,
  options: { timeoutMs?: number; intervalMs?: number } = {},
): Promise<void> {
  const timeoutMs = options.timeoutMs ?? 60_000;
  const intervalMs = options.intervalMs ?? 250;
  const deadline = Date.now() + timeoutMs;
  let last: unknown;
  while (Date.now() < deadline) {
    try {
      await driver.query("SELECT 1", [], "strong");
      return;
    } catch (error) {
      last = error;
      await Bun.sleep(intervalMs);
    }
  }
  throw new SqlError(
    `the store did not answer within ${timeoutMs}ms: ${
      last instanceof Error ? last.message : String(last)
    }`,
    "SELECT 1",
  );
}

export class SqlError extends Error {
  constructor(
    message: string,
    readonly statement: string,
  ) {
    super(message);
    this.name = "SqlError";
  }
}

interface RqliteResult {
  error?: string;
  rows_affected?: number;
  /** rqlite 10 names it `last_insert_id`; older releases used `last_insert_rowid`. */
  last_insert_id?: number;
  last_insert_rowid?: number;
  columns?: string[];
  types?: string[];
  values?: unknown[][];
}

interface RqliteAnswer {
  results?: RqliteResult[];
  error?: string;
}

export interface RqliteOptions {
  /** e.g. `http://rqlite:4001`. Never published outside the compose network. */
  url: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

/**
 * rqlite's HTTP API. Statements are arrays of `[sql, ...params]`; nothing is ever
 * interpolated into SQL text here, because provenance of a value is not something the
 * callers can be trusted to have checked.
 */
export function rqliteDriver(options: RqliteOptions): SqlDriver {
  const doFetch = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? 5000;
  const base = options.url.replace(/\/+$/, "");

  async function post(path: string, body: unknown): Promise<RqliteAnswer> {
    const response = await doFetch(`${base}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    // A leader change answers 503 while the cluster elects; the caller sees a failed
    // write rather than a retry, because a write that landed twice is worse than one
    // the client can repeat.
    const text = await response.text();
    let answer: RqliteAnswer;
    try {
      answer = JSON.parse(text) as RqliteAnswer;
    } catch {
      throw new SqlError(`rqlite answered ${response.status}: ${text.slice(0, 200)}`, "");
    }
    if (!response.ok && !answer.results) {
      throw new SqlError(
        answer.error ?? `rqlite answered ${response.status}`,
        "",
      );
    }
    return answer;
  }

  function firstResult(answer: RqliteAnswer, sql: string): RqliteResult {
    if (answer.error) throw new SqlError(answer.error, sql);
    const result = answer.results?.[0];
    if (!result) throw new SqlError("rqlite returned no result", sql);
    if (result.error) throw new SqlError(result.error, sql);
    return result;
  }

  function rowsOf<T>(result: RqliteResult): T[] {
    const columns = result.columns ?? [];
    const values = result.values ?? [];
    return values.map((row) => {
      const record: Record<string, unknown> = {};
      for (let index = 0; index < columns.length; index += 1) {
        record[columns[index] ?? ""] = row[index];
      }
      return record as T;
    });
  }

  const driver: SqlDriver = {
    async query<T>(sql: string, params: SqlParams = [], level: ReadLevel = "strong"): Promise<T[]> {
      const answer = await post(`/db/query?level=${level}&pretty=false`, [[sql, ...params]]);
      return rowsOf<T>(firstResult(answer, sql));
    },

    async execute(sql: string, params: SqlParams = []): Promise<SqlResult> {
      const answer = await post("/db/execute?pretty=false", [[sql, ...params]]);
      const result = firstResult(answer, sql);
      return {
        changes: result.rows_affected ?? 0,
        lastInsertRowid: result.last_insert_id ?? result.last_insert_rowid ?? 0,
      };
    },

    async executeRows<T>(sql: string, params: SqlParams = []): Promise<T[]> {
      // The unified endpoint routes a statement by `sqlite3_stmt_readonly`, so a write
      // with RETURNING reaches the leader and its rows come back in the same answer.
      const answer = await post("/db/request?pretty=false", [[sql, ...params]]);
      return rowsOf<T>(firstResult(answer, sql));
    },

    async batch(statements: ReadonlyArray<SqlStatement>): Promise<SqlResult[]> {
      if (statements.length === 0) return [];
      const answer = await post(
        "/db/execute?transaction=true&pretty=false",
        statements.map((statement) => [statement.sql, ...(statement.params ?? [])]),
      );
      if (answer.error) throw new SqlError(answer.error, statements[0]?.sql ?? "");
      const results = answer.results ?? [];
      return results.map((result, index) => {
        const sql = statements[index]?.sql ?? "";
        if (result.error) throw new SqlError(result.error, sql);
        return {
          changes: result.rows_affected ?? 0,
          lastInsertRowid: result.last_insert_id ?? result.last_insert_rowid ?? 0,
        };
      });
    },

    async exec(sql: string): Promise<void> {
      await post("/db/execute?pretty=false", [[sql]]);
    },

    close() {},
  };

  return driver;
}

function toBindValue(value: SqlValue): string | number | bigint | Uint8Array | null {
  return value;
}

/**
 * `bun:sqlite` behind the same interface. Tests use this, and it enforces the same
 * batch atomicity, so a passing test means the store works rather than the fake being
 * lenient.
 */
export function sqliteDriver(path = ":memory:"): SqlDriver {
  const db = new Database(path, { create: true });
  const bind = (params: SqlParams) => params.map(toBindValue);

  const driver: SqlDriver = {
    async query<T>(sql: string, params: SqlParams = []): Promise<T[]> {
      try {
        return db.prepare(sql).all(...bind(params)) as T[];
      } catch (error) {
        throw new SqlError(error instanceof Error ? error.message : String(error), sql);
      }
    },

    async execute(sql: string, params: SqlParams = []): Promise<SqlResult> {
      try {
        const result = db.prepare(sql).run(...bind(params));
        return {
          changes: Number(result.changes),
          lastInsertRowid: Number(result.lastInsertRowid),
        };
      } catch (error) {
        throw new SqlError(error instanceof Error ? error.message : String(error), sql);
      }
    },

    async executeRows<T>(sql: string, params: SqlParams = []): Promise<T[]> {
      try {
        return db.prepare(sql).all(...bind(params)) as T[];
      } catch (error) {
        throw new SqlError(error instanceof Error ? error.message : String(error), sql);
      }
    },

    async batch(statements: ReadonlyArray<SqlStatement>): Promise<SqlResult[]> {
      const results: SqlResult[] = [];
      db.exec("BEGIN");
      try {
        for (const statement of statements) {
          const result = db.prepare(statement.sql).run(...bind(statement.params ?? []));
          results.push({
            changes: Number(result.changes),
            lastInsertRowid: Number(result.lastInsertRowid),
          });
        }
        db.exec("COMMIT");
        return results;
      } catch (error) {
        db.exec("ROLLBACK");
        if (error instanceof SqlError) throw error;
        throw new SqlError(
          error instanceof Error ? error.message : String(error),
          statements[0]?.sql ?? "",
        );
      }
    },

    async exec(sql: string): Promise<void> {
      try {
        db.exec(sql);
      } catch (error) {
        throw new SqlError(error instanceof Error ? error.message : String(error), sql);
      }
    },

    close() {
      db.close();
    },
  };

  return driver;
}
