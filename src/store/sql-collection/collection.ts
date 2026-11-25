/**
 * The write half of a SQL collection (0007, 0023, 0038, 0071, 0078).
 *
 * A record write and every row that describes it — its search row, its links, its text
 * index fragments and any audit statement the caller supplies — go into one batch, which
 * rqlite runs as one transaction (`SqlDriver.batch`), so none of them can disagree.
 */

import { ConflictError, NotFoundError } from "../jsonl";
import type { SqlStatement } from "../sql";
import type { Versioned } from "../types";
import type { AsyncCollection } from "./contract";
import type { SqlParams } from "./filters";
import { conflict, SqlCollectionBase, stamps } from "./base";

export class SqlCollection<T extends Versioned>
  extends SqlCollectionBase<T>
  implements AsyncCollection<T>
{
  /** Removing a record's search rows, without re-reading the record. */
  #removeSearchStatements(id: string): SqlStatement[] {
    if (!this.search) return [];
    const key: SqlParams = [this.kind, this.scope, id];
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
    if (!this.search) return [];

    const key: SqlParams = [this.kind, this.scope, record.id];
    const removeFts: SqlStatement = {
      sql: `INSERT INTO search_fts (search_fts, rowid, title, body)
            SELECT 'delete', rowid, title, body FROM search
             WHERE kind = ? AND scope = ? AND id = ?`,
      params: key,
    };
    const document = this.search(record);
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
    if (!this.links) return [];
    return [
      {
        sql: "DELETE FROM issue_links WHERE scope = ? AND via_kind = ? AND via_id = ?",
        params: [this.scope, this.kind, id],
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
    if (!this.links) return [];
    const statements = this.#removeLinkStatements(record.id);
    const at = this.now();
    const seen = new Set<string>();
    for (const link of this.links(record)) {
      if (!Number.isSafeInteger(link.targetNumber) || link.targetNumber <= 0) continue;
      const target = link.targetScope ?? this.scope;
      if (target === this.scope && link.targetNumber === link.subjectNumber) continue;
      const key = `${target}#${link.targetNumber}`;
      if (seen.has(key)) continue;
      seen.add(key);
      statements.push({
        sql: `INSERT OR IGNORE INTO issue_links
                (scope, subject_number, via_kind, via_id, target_scope, target_number, closes,
                 created_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        params: [
          this.scope,
          link.subjectNumber,
          this.kind,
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
    const current = await this.row(record.id);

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

    const { createdAt, updatedAt } = stamps(record, this.now());
    const statements: SqlStatement[] = current
      ? [
          {
            sql: `UPDATE records SET version = ?, doc = ?, updated_at = ?
                   WHERE kind = ? AND scope = ? AND id = ? AND version = ?`,
            params: [
              record.version,
              JSON.stringify(record),
              updatedAt,
              this.kind,
              this.scope,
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
              this.kind,
              this.scope,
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
    if (this.textIndex) statements.push(...this.textIndex.put(record));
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
      return await this.driver.batch(statements);
    } catch (failure) {
      throw conflict(failure, id);
    }
  }

  async #prepareDelete(id: string, expectedVersion?: number): Promise<SqlStatement[]> {
    const current = await this.row(id);
    if (!current) throw new NotFoundError(`${id} does not exist`);
    // Only the indexed kinds need the record's fields; a collection without an index
    // must not start failing a delete on a document it never had to read.
    const record = this.textIndex ? this.decode(current, id) : undefined;

    if (expectedVersion !== undefined && current.version !== expectedVersion) {
      throw new ConflictError(
        `${id} is at version ${current.version}, expected ${expectedVersion}`,
      );
    }

    return [
      {
        sql: `DELETE FROM records
               WHERE kind = ? AND scope = ? AND id = ? AND version = ?`,
        params: [this.kind, this.scope, id, current.version],
      },
      ...this.#removeSearchStatements(id),
      ...this.#removeLinkStatements(id),
      ...(this.textIndex && record ? this.textIndex.remove(record) : []),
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
