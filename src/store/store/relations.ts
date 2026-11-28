/**
 * The relation table on the JSONL double (0110).
 *
 * The double has no SQL, so the index is a map of ends to ids, built from the projection
 * the bucket loaded and kept in step by every write. The extra statements a mutation hands
 * over are ignored here, exactly as the JSONL collections ignore theirs: the double is for
 * logic, not for proving atomicity.
 */

import { NotFoundError, type JsonlCollection } from "../jsonl";
import type { RelationRecord, RelationTable } from "../types";

function end(scope: string, number: number): string {
  return `${scope}#${number}`;
}

export class JsonlRelations implements RelationTable {
  readonly #records: JsonlCollection<RelationRecord>;
  readonly #byEnd = new Map<string, Set<string>>();
  #indexed = false;

  constructor(records: JsonlCollection<RelationRecord>) {
    this.#records = records;
  }

  /** Built once, from the records the bucket replayed, so a reopen answers the same rows. */
  async #index(): Promise<void> {
    if (this.#indexed) return;
    for (const record of await this.#records.list()) this.#add(record);
    this.#indexed = true;
  }

  #add(record: RelationRecord): void {
    for (const key of [
      end(record.fromScope, record.fromNumber),
      end(record.toScope, record.toNumber),
    ]) {
      const ids = this.#byEnd.get(key);
      if (ids) ids.add(record.id);
      else this.#byEnd.set(key, new Set([record.id]));
    }
  }

  #remove(record: RelationRecord): void {
    for (const key of [
      end(record.fromScope, record.fromNumber),
      end(record.toScope, record.toNumber),
    ]) {
      const ids = this.#byEnd.get(key);
      ids?.delete(record.id);
      if (ids?.size === 0) this.#byEnd.delete(key);
    }
  }

  async get(id: string): Promise<RelationRecord | undefined> {
    return await this.#records.get(id);
  }

  async touching(scope: string, number: number): Promise<RelationRecord[]> {
    await this.#index();
    const ids = this.#byEnd.get(end(scope, number));
    if (!ids) return [];
    const rows = await this.#records.listByIds([...ids]);
    return rows.sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0));
  }

  /** A repeated add is the same row, so it keeps the first one's attribution and time. */
  async putWith(
    record: RelationRecord,
    _statements: readonly unknown[] = [],
  ): Promise<RelationRecord> {
    await this.#index();
    const existing = await this.#records.get(record.id);
    if (existing) return existing;
    await this.#records.put(record, 0);
    this.#add(record);
    return record;
  }

  async deleteWith(id: string, _statements: readonly unknown[] = []): Promise<void> {
    await this.#index();
    const record = await this.#records.get(id);
    if (!record) throw new NotFoundError(`${id} does not exist`);
    await this.#records.delete(id);
    this.#remove(record);
  }
}
