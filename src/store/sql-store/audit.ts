import type { SqlStatement } from "../sql";
import type { AuditRecord } from "../types";

/**
 * The statement that appends an audit record, for callers that must land it in the same
 * transaction as the change it describes (0038). `SqlAuditCollection.append` uses the
 * same shape, so one rule about what a record contains exists in one place.
 */
export function auditStatement(record: AuditRecord): SqlStatement {
  return {
    sql: `INSERT INTO audit (id, at, actor, action, scope, target, ip, user_agent, detail)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    params: [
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
  };
}
