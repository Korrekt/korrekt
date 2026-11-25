/** The audit collection: append-only, so there is no update path and `delete` throws (D36). */

import { ConflictError } from "../jsonl";
import type { SqlDriver } from "../sql";
import type { AuditAction, AuditRecord } from "../types";
import type { AsyncCollection } from "./contract";
import { conflict } from "./base";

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
