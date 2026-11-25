/**
 * The read half of a SQL collection (0007).
 *
 * `Collection` in types.ts is synchronous because it fronts an in-memory projection.
 * The SQL store has no projection — a replica holds no unique state — so every method
 * here answers a promise. The *semantics* are the ones `JsonlCollection` enforced:
 * compare-and-set on an expected version, a record's version must strictly increase,
 * a duplicate insert is a conflict and a missing delete is not found.
 */

import { ConflictError, CorruptStoreError } from "../jsonl";
import type { SqlDriver, SqlValue } from "../sql";
import type { TextIndexer } from "../search-index";
import type { ListPage, RecordFilter, Versioned } from "../types";
import type { LinkRow, SearchDocument, SqlCollectionOptions } from "./contract";
import { ORDER_FIELDS, recordWhere } from "./filters";

interface RecordRow {
  id: string;
  version: number;
  doc: string;
  created_at: number;
  updated_at: number;
}

export function time(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? Math.trunc(value) : undefined;
}

/**
 * A record's own timestamps win; records that carry none (labels, notifications written
 * by older code) fall back to the write time, so `list()` still has an order.
 */
export function stamps(record: Versioned, now: number): { createdAt: number; updatedAt: number } {
  const fields = record as Versioned & {
    at?: number;
    createdAt?: number;
    updatedAt?: number;
    enqueuedAt?: number;
    submittedAt?: number;
  };
  const createdAt =
    time(fields.createdAt) ??
    time(fields.enqueuedAt) ??
    time(fields.at) ??
    time(fields.submittedAt) ??
    now;
  const updatedAt =
    time(fields.updatedAt) ?? time(fields.at) ?? time(fields.submittedAt) ?? createdAt;
  return { createdAt, updatedAt };
}

/** A UNIQUE failure means another writer inserted the row between our read and our write. */
export function conflict(error: unknown, id: string): Error {
  if (error instanceof ConflictError) return error;
  const message = error instanceof Error ? error.message : String(error);
  if (/UNIQUE constraint failed/i.test(message)) {
    return new ConflictError(`${id} already exists`);
  }
  return error instanceof Error ? error : new Error(message);
}

export class SqlCollectionBase<T extends Versioned> {
  protected readonly driver: SqlDriver;
  protected readonly kind: string;
  protected readonly scope: string;
  protected readonly now: () => number;
  protected readonly search: ((record: T) => SearchDocument | undefined) | undefined;
  protected readonly links: ((record: T) => LinkRow[]) | undefined;
  protected readonly strong: boolean;
  protected readonly textIndex: TextIndexer<T> | undefined;

  constructor(options: SqlCollectionOptions<T>) {
    this.driver = options.driver;
    this.kind = options.kind;
    this.scope = options.scope;
    this.now = options.now;
    this.search = options.search;
    this.links = options.links;
    this.strong = options.strong ?? false;
    this.textIndex = options.textIndex;
  }

  protected async row(id: string): Promise<RecordRow | undefined> {
    const rows = await this.driver.query<RecordRow>(
      `SELECT id, version, doc, created_at, updated_at
         FROM records
        WHERE kind = ? AND scope = ? AND id = ?`,
      [this.kind, this.scope, id],
    );
    return rows[0];
  }

  protected decode(row: RecordRow, id: string): T {
    try {
      return JSON.parse(row.doc) as T;
    } catch (failure) {
      throw new CorruptStoreError(
        `${this.kind}/${this.scope}/${id}: ${(failure as Error).message}`,
      );
    }
  }

  async get(id: string): Promise<T | undefined> {
    const row = await this.row(id);
    return row ? this.decode(row, id) : undefined;
  }

  async has(id: string): Promise<boolean> {
    const rows = await this.driver.query<{ one: number }>(
      `SELECT 1 AS one FROM records
        WHERE kind = ? AND scope = ? AND id = ? LIMIT 1`,
      [this.kind, this.scope, id],
    );
    return rows.length > 0;
  }

  /** Oldest first, with the id as a stable tiebreak when two writes share a timestamp. */
  async list(): Promise<T[]> {
    const rows = await this.driver.query<RecordRow>(
      `SELECT id, version, doc, created_at, updated_at
         FROM records
        WHERE kind = ? AND scope = ?
        ORDER BY updated_at ASC, id ASC`,
      [this.kind, this.scope],
      this.strong ? "strong" : "weak",
    );
    return rows.map((row) => this.decode(row, row.id));
  }

  async listByIds(ids: readonly string[]): Promise<T[]> {
    const wanted = [...new Set(ids)];
    const records: T[] = [];
    // SQLite's variable limit is a runtime surprise; 500 keeps every statement bounded.
    for (let index = 0; index < wanted.length; index += 500) {
      const chunk = wanted.slice(index, index + 500);
      const rows = await this.driver.query<RecordRow>(
        `SELECT id, version, doc, created_at, updated_at
           FROM records
          WHERE kind = ? AND scope = ?
            AND id IN (${chunk.map(() => "?").join(", ")})
          ORDER BY updated_at ASC, id ASC`,
        [this.kind, this.scope, ...chunk],
        this.strong ? "strong" : "weak",
      );
      for (const row of rows) records.push(this.decode(row, row.id));
    }
    return records;
  }

  async size(): Promise<number> {
    const rows = await this.driver.query<{ count: number }>(
      "SELECT COUNT(*) AS count FROM records WHERE kind = ? AND scope = ?",
      [this.kind, this.scope],
      this.strong ? "strong" : "weak",
    );
    return Number(rows[0]?.count ?? 0);
  }

  /**
   * One page without loading the pages before it (performance.md).
   *
   * The tiebreak is `updated_at ASC, id ASC` because that is `list()`'s order, and the
   * routes sort a stable array: two records with the same sort key kept the order the
   * collection gave them. Repeating it here is what keeps a page byte-identical.
   */
  async listPage(page: ListPage): Promise<T[]> {
    const limit = Math.max(0, Math.trunc(page.limit));
    if (limit === 0 || !Number.isFinite(limit)) return [];
    const offset = Math.max(0, Math.trunc(page.offset));
    const where = recordWhere(page.filter);
    const direction = page.order.direction === "asc" ? "ASC" : "DESC";
    const rows = await this.driver.query<RecordRow>(
      `SELECT id, version, doc, created_at, updated_at
         FROM records
        WHERE kind = ? AND scope = ?${where.clauses.map((clause) => ` AND ${clause}`).join("")}
        ORDER BY ${ORDER_FIELDS[page.order.field]} ${direction}, updated_at ASC, id ASC
        LIMIT ? OFFSET ?`,
      [this.kind, this.scope, ...where.params, limit, Number.isFinite(offset) ? offset : 0],
      this.strong ? "strong" : "weak",
    );
    return rows.map((row) => this.decode(row, row.id));
  }

  /** The size of the set `listPage` pages through, for the same filter. */
  async count(filter: RecordFilter = {}): Promise<number> {
    const where = recordWhere(filter);
    const rows = await this.driver.query<{ count: number }>(
      `SELECT COUNT(*) AS count
         FROM records
        WHERE kind = ? AND scope = ?${where.clauses.map((clause) => ` AND ${clause}`).join("")}`,
      [this.kind, this.scope, ...where.params],
      this.strong ? "strong" : "weak",
    );
    return Number(rows[0]?.count ?? 0);
  }

  async nextVersion(id: string): Promise<number> {
    return ((await this.row(id))?.version ?? 0) + 1;
  }
}
