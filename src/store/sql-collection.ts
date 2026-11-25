/**
 * Collections over the SQL store (0007).
 *
 * `Collection` in types.ts is synchronous because it fronts an in-memory projection.
 * The SQL store has no projection — a replica holds no unique state — so every method
 * here answers a promise. The *semantics* are the ones `JsonlCollection` enforced:
 * compare-and-set on an expected version, a record's version must strictly increase,
 * a duplicate insert is a conflict and a missing delete is not found.
 *
 * Atomicity comes from `SqlDriver.batch`, which rqlite runs as one transaction, so a
 * record and its search row cannot disagree (0023).
 */

import { ConflictError, CorruptStoreError, NotFoundError } from "./jsonl";
import type { SqlDriver, SqlStatement, SqlValue } from "./sql";
import type { TextIndexer } from "./search-index";
import type {
  AuditAction,
  AuditRecord,
  Collection,
  ListPage,
  RecordFilter,
  RecordOrder,
  Versioned,
} from "./types";

/** The async counterpart of `Collection<T>` in types.ts — the same contract, one name. */
export type AsyncCollection<T extends Versioned> = Collection<T>;

export interface SearchDocument {
  title: string;
  body: string;
}

/**
 * One reference a record's text made, as the write path records it (0071).
 *
 * The collection owns the provenance — its kind and the record's id — because that is what
 * a rewrite has to name to replace exactly its own rows. The caller supplies only what the
 * text said.
 */
export interface LinkRow {
  /** The record the reference is shown on. Issue and pull numbers share one sequence. */
  subjectNumber: number;
  /** Absent means the collection's own repository. */
  targetScope?: string;
  targetNumber: number;
  /** The text asked for a close on merge (0078). */
  closes?: boolean;
}

export interface SqlCollectionOptions<T extends Versioned> {
  driver: SqlDriver;
  kind: string;
  /** `''` for deployment-wide records, the repository key for RepoStore collections. */
  scope: string;
  now: () => number;
  /**
   * Set only for kinds FTS5 indexes (0023). Returning `undefined` removes a stale row,
   * so a record that stops being searchable does not linger in the index.
   */
  search?: (record: T) => SearchDocument | undefined;
  /**
   * Set only for text that can carry references (0071). The rows replace whatever this
   * record recorded before, in the same batch as the record itself: an edit that removes a
   * `#42` must remove the link with it, and a failed write must not leave one behind.
   */
  links?: (record: T) => LinkRow[];
  /**
   * Read at the leader's consistency (0007 store-5). Identity, membership and repository
   * visibility decide who may do what, so a follower's lag must not answer for them:
   * a revoked membership that is still readable for a second is an access control bug.
   */
  strong?: boolean;
  /**
   * The issue/pull candidate index (0070). Its statements join the record write in the
   * same batch, so the index cannot lag the mutation.
   */
  textIndex?: TextIndexer<T>;
}

interface RecordRow {
  id: string;
  version: number;
  doc: string;
  created_at: number;
  updated_at: number;
}

function time(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? Math.trunc(value) : undefined;
}

/**
 * A record's own timestamps win; records that carry none (labels, notifications written
 * by older code) fall back to the write time, so `list()` still has an order.
 */
function stamps(record: Versioned, now: number): { createdAt: number; updatedAt: number } {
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
function conflict(error: unknown, id: string): Error {
  if (error instanceof ConflictError) return error;
  const message = error instanceof Error ? error.message : String(error);
  if (/UNIQUE constraint failed/i.test(message)) {
    return new ConflictError(`${id} already exists`);
  }
  return error instanceof Error ? error : new Error(message);
}

/**
 * The fields a `RecordOrder` can name, as SQL.
 *
 * The two timestamps read the columns, not the document: `stamps()` writes a record's own
 * `createdAt`/`updatedAt` into them, `list()` already orders by `updated_at`, and reading
 * an integer column is what keeps a 100k-row page from parsing every document to sort it.
 * `commentCount` has no column, so it is the one expression.
 */
const ORDER_FIELDS = {
  createdAt: "created_at",
  updatedAt: "updated_at",
  commentCount: "json_extract(doc, '$.commentCount')",
} as const satisfies Record<RecordOrder["field"], string>;

/**
 * The clauses a filter compiles to. `listPage` and `count` share this so a page and its
 * total cannot describe different sets; the routes' in-memory fallback evaluates the same
 * `RecordFilter`, and the equivalence test holds the two answers equal.
 *
 * Labels are stored as bare names on an issue or pull, not as label objects, so the array
 * element itself is compared. `json_extract(value, '$.name')` would match nothing here and
 * silently select an empty set.
 */
function recordWhere(filter: RecordFilter): { clauses: string[]; params: SqlValue[] } {
  const clauses: string[] = [];
  const params: SqlValue[] = [];

  if (filter.state !== undefined) {
    clauses.push("json_extract(doc, '$.state') = ?");
    params.push(filter.state);
  }
  if (filter.stateNot !== undefined) {
    clauses.push("json_extract(doc, '$.state') <> ?");
    params.push(filter.stateNot);
  }
  for (const label of filter.labels ?? []) {
    // `NOCASE` is SQLite's ASCII-only fold; `filterInSql` refuses anything it cannot fold.
    clauses.push(
      `EXISTS (SELECT 1 FROM json_each(json_extract(doc, '$.labels'))
                WHERE value = ? COLLATE NOCASE)`,
    );
    params.push(label);
  }
  if (filter.milestone === "none") {
    clauses.push("json_extract(doc, '$.milestone') IS NULL");
  } else if (filter.milestone !== undefined) {
    clauses.push("json_extract(doc, '$.milestone') = ?");
    params.push(filter.milestone);
  }
  if (filter.assignee === "none") {
    clauses.push("COALESCE(json_array_length(json_extract(doc, '$.assignees')), 0) = 0");
  } else if (filter.assignee !== undefined) {
    clauses.push(
      `EXISTS (SELECT 1 FROM json_each(json_extract(doc, '$.assignees')) WHERE value = ?)`,
    );
    params.push(filter.assignee);
  }
  if (filter.author !== undefined) {
    clauses.push("json_extract(doc, '$.author.login') = ?");
    params.push(filter.author);
  }
  if (filter.head !== undefined) {
    clauses.push("json_extract(doc, '$.headRef') = ?");
    params.push(filter.head);
  }
  if (filter.base !== undefined) {
    clauses.push("json_extract(doc, '$.baseRef') = ?");
    params.push(filter.base);
  }

  return { clauses, params };
}

/**
 * Whether SQL can answer this filter with exactly the records the in-memory scan would
 * keep. Only labels can differ: SQLite's `NOCASE` folds ASCII, while the route compares
 * `toLowerCase()`, so a label with a non-ASCII letter would select a different set. Such a
 * query takes the scan rather than being answered slightly wrong.
 */
export function filterInSql(filter: RecordFilter): boolean {
  return (filter.labels ?? []).every((label) => /^[\x00-\x7f]*$/.test(label));
}

export class SqlCollection<T extends Versioned> implements AsyncCollection<T> {
  readonly #driver: SqlDriver;
  readonly #kind: string;
  readonly #scope: string;
  readonly #now: () => number;
  readonly #search: ((record: T) => SearchDocument | undefined) | undefined;
  readonly #links: ((record: T) => LinkRow[]) | undefined;
  readonly #strong: boolean;
  readonly #textIndex: TextIndexer<T> | undefined;

  constructor(options: SqlCollectionOptions<T>) {
    this.#driver = options.driver;
    this.#kind = options.kind;
    this.#scope = options.scope;
    this.#now = options.now;
    this.#search = options.search;
    this.#links = options.links;
    this.#strong = options.strong ?? false;
    this.#textIndex = options.textIndex;
  }

  async #row(id: string): Promise<RecordRow | undefined> {
    const rows = await this.#driver.query<RecordRow>(
      `SELECT id, version, doc, created_at, updated_at
         FROM records
        WHERE kind = ? AND scope = ? AND id = ?`,
      [this.#kind, this.#scope, id],
    );
    return rows[0];
  }

  #decode(row: RecordRow, id: string): T {
    try {
      return JSON.parse(row.doc) as T;
    } catch (failure) {
      throw new CorruptStoreError(
        `${this.#kind}/${this.#scope}/${id}: ${(failure as Error).message}`,
      );
    }
  }

  async get(id: string): Promise<T | undefined> {
    const row = await this.#row(id);
    return row ? this.#decode(row, id) : undefined;
  }

  async has(id: string): Promise<boolean> {
    const rows = await this.#driver.query<{ one: number }>(
      `SELECT 1 AS one FROM records
        WHERE kind = ? AND scope = ? AND id = ? LIMIT 1`,
      [this.#kind, this.#scope, id],
    );
    return rows.length > 0;
  }

  /** Oldest first, with the id as a stable tiebreak when two writes share a timestamp. */
  async list(): Promise<T[]> {
    const rows = await this.#driver.query<RecordRow>(
      `SELECT id, version, doc, created_at, updated_at
         FROM records
        WHERE kind = ? AND scope = ?
        ORDER BY updated_at ASC, id ASC`,
      [this.#kind, this.#scope],
      this.#strong ? "strong" : "weak",
    );
    return rows.map((row) => this.#decode(row, row.id));
  }

  async listByIds(ids: readonly string[]): Promise<T[]> {
    const wanted = [...new Set(ids)];
    const records: T[] = [];
    // SQLite's variable limit is a runtime surprise; 500 keeps every statement bounded.
    for (let index = 0; index < wanted.length; index += 500) {
      const chunk = wanted.slice(index, index + 500);
      const rows = await this.#driver.query<RecordRow>(
        `SELECT id, version, doc, created_at, updated_at
           FROM records
          WHERE kind = ? AND scope = ?
            AND id IN (${chunk.map(() => "?").join(", ")})
          ORDER BY updated_at ASC, id ASC`,
        [this.#kind, this.#scope, ...chunk],
        this.#strong ? "strong" : "weak",
      );
      for (const row of rows) records.push(this.#decode(row, row.id));
    }
    return records;
  }

  async size(): Promise<number> {
    const rows = await this.#driver.query<{ count: number }>(
      "SELECT COUNT(*) AS count FROM records WHERE kind = ? AND scope = ?",
      [this.#kind, this.#scope],
      this.#strong ? "strong" : "weak",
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
    const rows = await this.#driver.query<RecordRow>(
      `SELECT id, version, doc, created_at, updated_at
         FROM records
        WHERE kind = ? AND scope = ?${where.clauses.map((clause) => ` AND ${clause}`).join("")}
        ORDER BY ${ORDER_FIELDS[page.order.field]} ${direction}, updated_at ASC, id ASC
        LIMIT ? OFFSET ?`,
      [this.#kind, this.#scope, ...where.params, limit, Number.isFinite(offset) ? offset : 0],
      this.#strong ? "strong" : "weak",
    );
    return rows.map((row) => this.#decode(row, row.id));
  }

  /** The size of the set `listPage` pages through, for the same filter. */
  async count(filter: RecordFilter = {}): Promise<number> {
    const where = recordWhere(filter);
    const rows = await this.#driver.query<{ count: number }>(
      `SELECT COUNT(*) AS count
         FROM records
        WHERE kind = ? AND scope = ?${where.clauses.map((clause) => ` AND ${clause}`).join("")}`,
      [this.#kind, this.#scope, ...where.params],
      this.#strong ? "strong" : "weak",
    );
    return Number(rows[0]?.count ?? 0);
  }

  async nextVersion(id: string): Promise<number> {
    return ((await this.#row(id))?.version ?? 0) + 1;
  }

  /** Removing a record's search rows, without re-reading the record. */
  #removeSearchStatements(id: string): SqlStatement[] {
    if (!this.#search) return [];
    const key: SqlParams = [this.#kind, this.#scope, id];
    return [
      {
        sql: `INSERT INTO search_fts (search_fts, rowid, title, body)
              SELECT 'delete', rowid, title, body FROM search
               WHERE kind = ? AND scope = ? AND id = ?`,
        params: key,
      },
      { sql: "DELETE FROM search WHERE kind = ? AND scope = ? AND id = ?", params: key },
    ];
  }

  /** Statements that keep `search` and `search_fts` in step with one record. */
  #searchStatements(record: T): SqlStatement[] {
    if (!this.#search) return [];

    const key: SqlParams = [this.#kind, this.#scope, record.id];
    const removeFts: SqlStatement = {
      sql: `INSERT INTO search_fts (search_fts, rowid, title, body)
            SELECT 'delete', rowid, title, body FROM search
             WHERE kind = ? AND scope = ? AND id = ?`,
      params: key,
    };
    const document = this.#search(record);
    if (!document) {
      return [
        removeFts,
        {
          sql: "DELETE FROM search WHERE kind = ? AND scope = ? AND id = ?",
          params: key,
        },
      ];
    }
    return [
      removeFts,
      {
        sql: `INSERT INTO search (kind, scope, id, title, body)
              VALUES (?, ?, ?, ?, ?)
              ON CONFLICT(kind, scope, id)
              DO UPDATE SET title = excluded.title, body = excluded.body`,
        params: [...key, document.title, document.body],
      },
      {
        sql: `INSERT INTO search_fts (rowid, title, body)
              SELECT rowid, title, body FROM search
               WHERE kind = ? AND scope = ? AND id = ?`,
        params: key,
      },
    ];
  }

  /** Removing the rows this text contributed, without needing to know what it said. */
  #removeLinkStatements(id: string): SqlStatement[] {
    if (!this.#links) return [];
    return [
      {
        sql: "DELETE FROM issue_links WHERE scope = ? AND via_kind = ? AND via_id = ?",
        params: [this.#scope, this.#kind, id],
      },
    ];
  }

  /**
   * Statements that replace this record's own reference rows (0071).
   *
   * The delete and the inserts land in the same batch as the record, so an edit that drops
   * a reference drops the row with it. A reference to the record itself is not recorded: the
   * pane would draw the record beside its own title, and nobody wrote that as a link.
   */
  #linkStatements(record: T): SqlStatement[] {
    if (!this.#links) return [];
    const statements = this.#removeLinkStatements(record.id);
    const at = this.#now();
    const seen = new Set<string>();
    for (const link of this.#links(record)) {
      if (!Number.isSafeInteger(link.targetNumber) || link.targetNumber <= 0) continue;
      const target = link.targetScope ?? this.#scope;
      if (target === this.#scope && link.targetNumber === link.subjectNumber) continue;
      const key = `${target}#${link.targetNumber}`;
      if (seen.has(key)) continue;
      seen.add(key);
      statements.push({
        sql: `INSERT OR IGNORE INTO issue_links
                (scope, subject_number, via_kind, via_id, target_scope, target_number, closes,
                 created_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        params: [
          this.#scope,
          link.subjectNumber,
          this.#kind,
          record.id,
          target,
          link.targetNumber,
          link.closes === true ? 1 : 0,
          at,
        ],
      });
    }
    return statements;
  }

  /**
   * The statements a put needs, after the checks that decide whether it may happen.
   * Extracted so `putWith` can add statements to the same batch: the audit record and
   * the change must land together or neither (0038).
   */
  async #preparePut(record: T, expectedVersion?: number): Promise<SqlStatement[]> {
    const current = await this.#row(record.id);

    if (expectedVersion !== undefined) {
      if (expectedVersion === 0) {
        if (current) throw new ConflictError(`${record.id} already exists`);
      } else if (!current || current.version !== expectedVersion) {
        throw new ConflictError(
          `${record.id} is at version ${current?.version ?? 0}, expected ${expectedVersion}`,
        );
      }
    }

    // The JSONL collection refused to go backwards and so does this one: an older
    // record arriving late must not overwrite a newer one.
    if (current && record.version <= current.version) {
      throw new ConflictError(
        `${record.id} version ${record.version} is not newer than ${current.version}`,
      );
    }

    const { createdAt, updatedAt } = stamps(record, this.#now());
    const statements: SqlStatement[] = current
      ? [
          {
            sql: `UPDATE records SET version = ?, doc = ?, updated_at = ?
                   WHERE kind = ? AND scope = ? AND id = ? AND version = ?`,
            params: [
              record.version,
              JSON.stringify(record),
              updatedAt,
              this.#kind,
              this.#scope,
              record.id,
              current.version,
            ],
          },
        ]
      : [
          {
            sql: `INSERT INTO records (kind, scope, id, version, doc, created_at, updated_at)
                  VALUES (?, ?, ?, ?, ?, ?, ?)`,
            params: [
              this.#kind,
              this.#scope,
              record.id,
              record.version,
              JSON.stringify(record),
              createdAt,
              updatedAt,
            ],
          },
        ];
    statements.push(...this.#searchStatements(record));
    statements.push(...this.#linkStatements(record));
    if (this.#textIndex) statements.push(...this.#textIndex.put(record));
    return statements;
  }

  async put(record: T, expectedVersion?: number): Promise<T> {
    return this.putWith(record, expectedVersion, []);
  }

  /**
   * A put and any additional statements in one transaction: rqlite runs a request's
   * statements atomically, so the record and its audit row cannot disagree.
   */
  async putWith(record: T, expectedVersion: number | undefined, extra: SqlStatement[]): Promise<T> {
    const statements = await this.#preparePut(record, expectedVersion);
    const results = await this.#batch([...statements, ...extra], record.id);

    // A lost compare-and-set changes no row; treating that as success would hide a
    // concurrent write, which is exactly what 0038 forbids.
    if (results[0]?.changes !== 1) {
      throw new ConflictError(`${record.id} was not written; a concurrent writer may have won`);
    }
    return record;
  }

  async #batch(statements: SqlStatement[], id: string) {
    try {
      return await this.#driver.batch(statements);
    } catch (failure) {
      throw conflict(failure, id);
    }
  }

  async #prepareDelete(id: string, expectedVersion?: number): Promise<SqlStatement[]> {
    const current = await this.#row(id);
    if (!current) throw new NotFoundError(`${id} does not exist`);
    // Only the indexed kinds need the record's fields; a collection without an index
    // must not start failing a delete on a document it never had to read.
    const record = this.#textIndex ? this.#decode(current, id) : undefined;

    if (expectedVersion !== undefined && current.version !== expectedVersion) {
      throw new ConflictError(
        `${id} is at version ${current.version}, expected ${expectedVersion}`,
      );
    }

    return [
      {
        sql: `DELETE FROM records
               WHERE kind = ? AND scope = ? AND id = ? AND version = ?`,
        params: [this.#kind, this.#scope, id, current.version],
      },
      ...this.#removeSearchStatements(id),
      ...this.#removeLinkStatements(id),
      ...(this.#textIndex && record ? this.#textIndex.remove(record) : []),
    ];
  }

  async delete(id: string, expectedVersion?: number): Promise<void> {
    return this.deleteWith(id, expectedVersion, []);
  }

  /** A delete and any additional statements in one transaction (0038). */
  async deleteWith(
    id: string,
    expectedVersion: number | undefined,
    extra: SqlStatement[],
  ): Promise<void> {
    const statements = await this.#prepareDelete(id, expectedVersion);
    const results = await this.#batch([...statements, ...extra], id);
    if (results[0]?.changes !== 1) {
      throw new ConflictError(`${id} was not deleted; a concurrent writer may have won`);
    }
  }
}

interface AuditRow {
  id: string;
  at: number;
  actor: string | null;
  action: string;
  scope: string | null;
  target: string | null;
  ip: string | null;
  user_agent: string | null;
  detail: string;
}

function auditRecord(row: AuditRow): AuditRecord {
  let actor: { sub: string; login: string } = { sub: "", login: "" };
  try {
    if (row.actor) actor = JSON.parse(row.actor) as { sub: string; login: string };
  } catch {
    // A record with a damaged actor is still evidence of the action; keep the rest.
  }
  let detail: AuditRecord["detail"];
  try {
    const parsed = JSON.parse(row.detail) as AuditRecord["detail"];
    if (parsed && typeof parsed === "object" && Object.keys(parsed).length > 0) detail = parsed;
  } catch {
    // Same reasoning: the row survives even if its detail does not parse.
  }
  return {
    id: row.id,
    version: 1,
    at: row.at,
    actor,
    action: row.action as AuditAction,
    scope: row.scope ?? "",
    target: row.target ?? "",
    ...(row.ip ? { ip: row.ip } : {}),
    ...(row.user_agent ? { userAgent: row.user_agent } : {}),
    ...(detail ? { detail } : {}),
  };
}

export class SqlAuditCollection implements AsyncCollection<AuditRecord> {
  readonly #driver: SqlDriver;

  constructor(driver: SqlDriver) {
    this.#driver = driver;
  }

  async #row(id: string): Promise<AuditRow | undefined> {
    const rows = await this.#driver.query<AuditRow>(
      `SELECT id, at, actor, action, scope, target, ip, user_agent, detail
         FROM audit WHERE id = ?`,
      [id],
    );
    return rows[0];
  }

  async get(id: string): Promise<AuditRecord | undefined> {
    const row = await this.#row(id);
    return row ? auditRecord(row) : undefined;
  }

  async has(id: string): Promise<boolean> {
    return (await this.#row(id)) !== undefined;
  }

  async list(): Promise<AuditRecord[]> {
    const rows = await this.#driver.query<AuditRow>(
      `SELECT id, at, actor, action, scope, target, ip, user_agent, detail
         FROM audit ORDER BY at ASC, id ASC`,
      [],
      "weak",
    );
    return rows.map(auditRecord);
  }

  async listByIds(ids: readonly string[]): Promise<AuditRecord[]> {
    const wanted = new Set(ids);
    return (await this.list()).filter((record) => wanted.has(record.id));
  }

  async size(): Promise<number> {
    const rows = await this.#driver.query<{ count: number }>(
      "SELECT COUNT(*) AS count FROM audit",
      [],
      "weak",
    );
    return Number(rows[0]?.count ?? 0);
  }

  async nextVersion(_id: string): Promise<number> {
    return 1;
  }

  /** Writes one record. A duplicate id is a conflict, never an update. */
  async append(record: AuditRecord): Promise<AuditRecord> {
    try {
      await this.#driver.execute(
        `INSERT INTO audit (id, at, actor, action, scope, target, ip, user_agent, detail)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          record.id,
          record.at,
          JSON.stringify(record.actor),
          record.action,
          record.scope,
          record.target,
          record.ip ?? null,
          record.userAgent ?? null,
          JSON.stringify(record.detail ?? {}),
        ],
      );
    } catch (failure) {
      throw conflict(failure, record.id);
    }
    return record;
  }

  async put(record: AuditRecord, expectedVersion?: number): Promise<AuditRecord> {
    if (expectedVersion !== undefined && expectedVersion !== 0) {
      throw new ConflictError(`${record.id} exists and audit records are append-only`);
    }
    return this.append(record);
  }

  async delete(_id?: string, _expectedVersion?: number): Promise<void> {
    throw new ConflictError("audit records are append-only");
  }
}

type SqlParams = ReadonlyArray<SqlValue>;
