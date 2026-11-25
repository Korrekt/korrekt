import { ConflictError, NotFoundError } from "../jsonl";
import type { AsyncCollection } from "../sql-collection";
import type { SqlDriver } from "../sql";
import type { CounterRecord } from "../types";

export const COUNTER_KIND = "counters";

export interface CounterRow {
  name: string;
  value: number;
}

/**
 * The `counters` table behind the `Collection<CounterRecord>` shape.
 *
 * JSONL stored `{id, version, next}` as a record. In SQL the value lives in its own row
 * so allocation is one atomic statement; this adapter keeps `repo.counters` honest for
 * the admin view without pretending a counter is a versioned record.
 */
export class SqlCounters implements AsyncCollection<CounterRecord> {
  readonly #driver: SqlDriver;
  readonly #scope: string;

  constructor(driver: SqlDriver, scope: string) {
    this.#driver = driver;
    this.#scope = scope;
  }

  async #row(name: string): Promise<CounterRow | undefined> {
    const rows = await this.#driver.query<CounterRow>(
      "SELECT name, value FROM counters WHERE kind = ? AND scope = ? AND name = ?",
      [COUNTER_KIND, this.#scope, name],
    );
    return rows[0];
  }

  #decode(row: CounterRow): CounterRecord {
    return { id: row.name, version: Number(row.value), next: Number(row.value) + 1 };
  }

  async get(id: string): Promise<CounterRecord | undefined> {
    const row = await this.#row(id);
    return row ? this.#decode(row) : undefined;
  }

  async has(id: string): Promise<boolean> {
    return (await this.#row(id)) !== undefined;
  }

  async list(): Promise<CounterRecord[]> {
    const rows = await this.#driver.query<CounterRow>(
      "SELECT name, value FROM counters WHERE kind = ? AND scope = ? ORDER BY name ASC",
      [COUNTER_KIND, this.#scope],
      "weak",
    );
    return rows.map((row) => this.#decode(row));
  }

  async listByIds(ids: readonly string[]): Promise<CounterRecord[]> {
    const wanted = new Set(ids);
    return (await this.list()).filter((record) => wanted.has(record.id));
  }

  async size(): Promise<number> {
    const rows = await this.#driver.query<{ count: number }>(
      "SELECT COUNT(*) AS count FROM counters WHERE kind = ? AND scope = ?",
      [COUNTER_KIND, this.#scope],
      "weak",
    );
    return Number(rows[0]?.count ?? 0);
  }

  async nextVersion(id: string): Promise<number> {
    const row = await this.#row(id);
    return (row ? Number(row.value) : 0) + 1;
  }

  async put(record: CounterRecord, expectedVersion?: number): Promise<CounterRecord> {
    const value = Math.max(0, Math.trunc(record.next) - 1);
    const current = await this.#row(record.id);

    if (expectedVersion !== undefined) {
      if (expectedVersion === 0) {
        if (current) throw new ConflictError(`${record.id} already exists`);
      } else if (!current || Number(current.value) !== expectedVersion) {
        throw new ConflictError(
          `${record.id} is at ${current?.value ?? 0}, expected ${expectedVersion}`,
        );
      }
    }

    if (!current) {
      try {
        await this.#driver.execute(
          "INSERT INTO counters (kind, scope, name, value) VALUES (?, ?, ?, ?)",
          [COUNTER_KIND, this.#scope, record.id, value],
        );
      } catch (failure) {
        const message = failure instanceof Error ? failure.message : String(failure);
        if (/UNIQUE constraint failed/i.test(message)) {
          throw new ConflictError(`${record.id} already exists`);
        }
        throw failure;
      }
    } else {
      const result = await this.#driver.execute(
        `UPDATE counters SET value = ?
          WHERE kind = ? AND scope = ? AND name = ? AND value = ?`,
        [value, COUNTER_KIND, this.#scope, record.id, Number(current.value)],
      );
      if (result.changes !== 1) {
        throw new ConflictError(`${record.id} changed while it was being written`);
      }
    }
    return { id: record.id, version: value, next: value + 1 };
  }

  async delete(id: string, expectedVersion?: number): Promise<void> {
    const current = await this.#row(id);
    if (!current) throw new NotFoundError(`${id} does not exist`);
    if (expectedVersion !== undefined && Number(current.value) !== expectedVersion) {
      throw new ConflictError(`${id} is at ${current.value}, expected ${expectedVersion}`);
    }
    await this.#driver.execute("DELETE FROM counters WHERE kind = ? AND scope = ? AND name = ?", [
      COUNTER_KIND,
      this.#scope,
      id,
    ]);
  }
}
