/**
 * The relation table on rqlite (0110).
 *
 * One table holding both ends of a relation, so every direction is an index read rather
 * than a walk of every repository's records (0023, 0071). It is not a `SqlCollection`: a
 * relation is a fact written once and withdrawn, never edited, and its ends are plain
 * columns the two indexes are built on.
 *
 * `putWith`/`deleteWith` take the caller's extra statements into the same batch, which
 * rqlite runs as one transaction — that is how the audit row lands with the mutation or
 * not at all (0038, 0039).
 */

import { ConflictError, NotFoundError } from "../jsonl";
import type { SqlDriver, SqlStatement } from "../sql";
import type { AtomicRelationTable, RelationKind, RelationRecord } from "../types";

interface RelationRow {
  id: string;
  kind: RelationKind;
  from_scope: string;
  from_number: number;
  to_scope: string;
  to_number: number;
  version: number;
  created_by: string;
  created_at: number;
}

const COLUMNS = `id, kind, from_scope, from_number, to_scope, to_number, version,
                 created_by, created_at`;

function record(row: RelationRow): RelationRecord {
  return {
    id: row.id,
    version: row.version,
    kind: row.kind,
    fromScope: row.from_scope,
    fromNumber: row.from_number,
    toScope: row.to_scope,
    toNumber: row.to_number,
    createdBy: row.created_by,
    createdAt: row.created_at,
  };
}

export class SqlRelations implements AtomicRelationTable {
  readonly #driver: SqlDriver;

  constructor(driver: SqlDriver) {
    this.#driver = driver;
  }

  /** The plain shape, for a caller that records its own audit entry. */
  async put(record: RelationRecord): Promise<RelationRecord> {
    return await this.putWith(record);
  }

  async delete(id: string): Promise<void> {
    // With no statements this is still one transaction: the read and the delete are the
    // batch, so nothing can be withdrawn between them.
    await this.deleteWith(id);
  }

  async get(id: string): Promise<RelationRecord | undefined> {
    const rows = await this.#driver.query<RelationRow>(
      `SELECT ${COLUMNS} FROM issue_relations WHERE id = ?`,
      [id],
    );
    const row = rows[0];
    return row ? record(row) : undefined;
  }

  /**
   * Both directions in one statement: SQLite plans the OR as one index per arm
   * (`MULTI-INDEX OR`), so the table is never scanned and a UNION ALL of two selects was
   * measured to buy nothing. The sort that remains is over the rows this issue touches.
   */
  async touching(scope: string, number: number): Promise<RelationRecord[]> {
    const rows = await this.#driver.query<RelationRow>(
      `SELECT ${COLUMNS} FROM issue_relations
        WHERE (from_scope = ? AND from_number = ?)
           OR (to_scope = ? AND to_number = ?)
        ORDER BY id`,
      [scope, number, scope, number],
    );
    return rows.map(record);
  }

  /**
   * A relation is written once: a repeated add leaves the first row, its attribution and
   * its timestamp standing, because the id already names the same two ends. The row the
   * table holds is what comes back, so a second caller is never reported as its author.
   */
  async putWith(
    record: RelationRecord,
    statements: readonly unknown[] = [],
  ): Promise<RelationRecord> {
    await this.#driver.batch([
      {
        sql: `INSERT INTO issue_relations (${COLUMNS})
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
              ON CONFLICT(id) DO NOTHING`,
        params: [
          record.id,
          record.kind,
          record.fromScope,
          record.fromNumber,
          record.toScope,
          record.toNumber,
          record.version,
          record.createdBy,
          record.createdAt,
        ],
      },
      ...(statements as readonly SqlStatement[]),
    ]);
    return (await this.get(record.id)) ?? record;
  }

  /**
   * The read first, as `SqlCollection` does: a delete that would change nothing must not
   * carry an audit row into the transaction and then report that it did nothing.
   */
  async deleteWith(id: string, statements: readonly unknown[] = []): Promise<void> {
    if (!(await this.get(id))) throw new NotFoundError(`${id} does not exist`);
    const results = await this.#driver.batch([
      { sql: "DELETE FROM issue_relations WHERE id = ?", params: [id] },
      ...(statements as readonly SqlStatement[]),
    ]);
    // Only another writer withdrawing the same row can land here between the read and the
    // delete; surfacing it is the same answer `SqlCollection` gives a lost write.
    if (results[0]?.changes !== 1) {
      throw new ConflictError(`${id} was not deleted; a concurrent writer may have won`);
    }
  }
}
