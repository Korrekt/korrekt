/**
 * The `approval_rules` and `approval_satisfactions` tables (0030).
 *
 * One satisfaction row per person per pull: switching capacity moves the approval instead
 * of adding one. Reads are strong, because the answer decides whether a merge may happen.
 */

import type { SqlDriver, SqlStatement, SqlValue } from "../../store/sql";
import { normalizePath } from "./shared";
import { cleanApprovers } from "./validate";
import type {
  ApprovalApproverKind,
  ApprovalRule,
  ApprovalRuleApprover,
  ApprovalRuleDraft,
  ApprovalRuleMode,
  ApprovalRuleStore,
  ApprovalSatisfaction,
} from "./types";

interface RuleRow {
  id: string;
  scope: string;
  pattern: string;
  mode: ApprovalRuleMode;
  count: number;
  optional: number;
  label: string | null;
  created_at: number;
  updated_at: number;
}

interface ApproverRow {
  rule_id: string;
  kind: ApprovalApproverKind;
  subject: string;
}

interface SatisfactionRow {
  scope: string;
  pull_number: number;
  rule_id: string | null;
  approver: string;
  capacity: string;
  head_sha: string;
  satisfied_at: number;
}

function ruleId(value: string | undefined): string {
  if (value === undefined) return crypto.randomUUID();
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(value)) {
    throw new Error(`approval rule id is not safe: ${JSON.stringify(value)}`);
  }
  return value;
}

export function createApprovalRuleStore(options: {
  driver: SqlDriver;
  now?: () => number;
}): ApprovalRuleStore {
  const driver = options.driver;
  const now = options.now ?? (() => Math.floor(Date.now() / 1000));

  async function loadRules(scope: string): Promise<ApprovalRule[]> {
    const rows = await driver.query<RuleRow>(
      `SELECT id, scope, pattern, mode, "count" AS count, "optional" AS optional, label,
              created_at, updated_at
         FROM approval_rules
        WHERE scope = ?
        ORDER BY created_at ASC, id ASC`,
      [scope],
      "strong",
    );
    if (rows.length === 0) return [];

    const approvers = await driver.query<ApproverRow>(
      `SELECT rule_id, kind, subject
         FROM approval_rule_approvers
        WHERE scope = ?
        ORDER BY rule_id ASC, kind ASC, subject ASC`,
      [scope],
      "strong",
    );
    const byRule = new Map<string, ApprovalRuleApprover[]>();
    for (const approver of approvers) {
      const list = byRule.get(approver.rule_id) ?? [];
      list.push({ kind: approver.kind, subject: approver.subject });
      byRule.set(approver.rule_id, list);
    }

    return rows.map((row) => ({
      id: row.id,
      scope: row.scope,
      pattern: row.pattern,
      mode: row.mode,
      count: Number(row.count),
      optional: Number(row.optional) === 1,
      ...(row.label ? { label: row.label } : {}),
      approvers: byRule.get(row.id) ?? [],
      createdAt: Number(row.created_at),
      updatedAt: Number(row.updated_at),
    }));
  }

  async function replaceRules(
    scope: string,
    input: { floor: number; rules: ApprovalRuleDraft[] },
  ): Promise<ApprovalRule[]> {
    const at = now();
    const statements: SqlStatement[] = [
      {
        sql: "DELETE FROM approval_rule_approvers WHERE scope = ?",
        params: [scope],
      },
      { sql: "DELETE FROM approval_rules WHERE scope = ?", params: [scope] },
    ];

    if (input.floor > 0) {
      statements.push({
        sql: `INSERT INTO approval_rules
                (scope, id, pattern, mode, "count", "optional", label, created_at, updated_at)
              VALUES (?, ?, '', 'floor', ?, 0, NULL, ?, ?)`,
        params: [scope, "floor", input.floor, at, at],
      });
    }

    const ids = new Set<string>();
    for (const draft of input.rules) {
      if (draft.mode === "floor") continue;
      const id = ruleId(draft.id);
      if (ids.has(id) || id === "floor") {
        throw new Error(`approval rule id ${JSON.stringify(id)} is already in the set`);
      }
      ids.add(id);
      statements.push({
        sql: `INSERT INTO approval_rules
                (scope, id, pattern, mode, "count", "optional", label, created_at, updated_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        params: [
          scope,
          id,
          normalizePath(draft.pattern),
          draft.mode,
          Math.trunc(draft.count),
          draft.optional === true ? 1 : 0,
          draft.label ?? null,
          at,
          at,
        ],
      });
      for (const approver of cleanApprovers(draft.approvers)) {
        statements.push({
          sql: `INSERT INTO approval_rule_approvers (scope, rule_id, kind, subject)
                VALUES (?, ?, ?, ?)`,
          params: [scope, id, approver.kind, approver.subject],
        });
      }
    }

    await driver.batch(statements);
    return await loadRules(scope);
  }

  async function deleteRules(scope: string): Promise<void> {
    await driver.batch([
      { sql: "DELETE FROM approval_rule_approvers WHERE scope = ?", params: [scope] },
      { sql: "DELETE FROM approval_rules WHERE scope = ?", params: [scope] },
    ]);
  }

  async function listSatisfactions(
    scope: string,
    pullNumber: number,
  ): Promise<ApprovalSatisfaction[]> {
    const rows = await driver.query<SatisfactionRow>(
      `SELECT scope, pull_number, rule_id, approver, capacity, head_sha, satisfied_at
         FROM approval_satisfactions
        WHERE scope = ? AND pull_number = ?
        ORDER BY satisfied_at ASC, approver ASC`,
      [scope, pullNumber],
      "strong",
    );
    return rows.map((row) => ({
      scope: row.scope,
      pullNumber: Number(row.pull_number),
      ...(row.rule_id ? { ruleId: row.rule_id } : {}),
      approver: row.approver,
      capacity: row.capacity,
      headSha: row.head_sha,
      satisfiedAt: Number(row.satisfied_at),
    }));
  }

  async function putSatisfaction(satisfaction: ApprovalSatisfaction): Promise<void> {
    await driver.execute(
      `INSERT INTO approval_satisfactions
              (scope, pull_number, rule_id, approver, capacity, head_sha, satisfied_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(scope, pull_number, approver) DO UPDATE SET
         rule_id = excluded.rule_id,
         capacity = excluded.capacity,
         head_sha = excluded.head_sha,
         satisfied_at = excluded.satisfied_at`,
      [
        satisfaction.scope,
        satisfaction.pullNumber,
        satisfaction.ruleId ?? null,
        satisfaction.approver,
        satisfaction.capacity,
        satisfaction.headSha,
        satisfaction.satisfiedAt,
      ],
    );
  }

  async function deleteSatisfaction(
    scope: string,
    pullNumber: number,
    approver: string,
  ): Promise<void> {
    await driver.execute(
      "DELETE FROM approval_satisfactions WHERE scope = ? AND pull_number = ? AND approver = ?",
      [scope, pullNumber, approver],
    );
  }

  async function dismissSatisfactions(
    scope: string,
    pullNumber: number,
    capacities: string[],
  ): Promise<number> {
    if (capacities.length === 0) return 0;
    const placeholders = capacities.map(() => "?").join(", ");
    const params: SqlValue[] = [scope, pullNumber, ...capacities];
    const result = await driver.execute(
      `DELETE FROM approval_satisfactions
        WHERE scope = ? AND pull_number = ? AND capacity IN (${placeholders})`,
      params,
    );
    return result.changes;
  }

  async function carrySatisfactions(
    scope: string,
    pullNumber: number,
    headSha: string,
  ): Promise<number> {
    const result = await driver.execute(
      `UPDATE approval_satisfactions
          SET head_sha = ?
        WHERE scope = ? AND pull_number = ? AND head_sha <> ?`,
      [headSha, scope, pullNumber, headSha],
    );
    return result.changes;
  }

  return {
    loadRules,
    replaceRules,
    deleteRules,
    listSatisfactions,
    putSatisfaction,
    deleteSatisfaction,
    dismissSatisfactions,
    carrySatisfactions,
  };
}
