/**
 * The API sets every timestamp to "now"; a screenshot of thirty issues all opened in the
 * same second does not read as a forge. Move the demo rows back over the last week, in
 * one transaction, after the records exist.
 *
 * Only the demo scope is touched, and only the fields that carry a time.
 */

import type { SqlDriver, SqlStatement } from "../../src/store/sql";

interface Row {
  id: string;
  doc: string;
}

function update(
  kind: string,
  scope: string,
  id: string,
  doc: unknown,
  created: number,
  updated: number,
): SqlStatement {
  return {
    sql: "UPDATE records SET doc = ?, created_at = ?, updated_at = ? WHERE kind = ? AND scope = ? AND id = ?",
    params: [JSON.stringify(doc), created, updated, kind, scope, id],
  };
}

export async function clearScope(driver: SqlDriver, scope: string): Promise<void> {
  await driver.batch([
    { sql: "DELETE FROM records WHERE scope = ?", params: [scope] },
    { sql: "DELETE FROM audit WHERE scope = ?", params: [scope] },
    { sql: "DELETE FROM search WHERE scope = ?", params: [scope] },
    { sql: "DELETE FROM issue_links WHERE scope = ?", params: [scope] },
    {
      sql: "DELETE FROM issue_relations WHERE from_scope = ? OR to_scope = ?",
      params: [scope, scope],
    },
    { sql: "DELETE FROM issue_search WHERE scope = ?", params: [scope] },
    { sql: "DELETE FROM issue_comment_search WHERE scope = ?", params: [scope] },
    { sql: "DELETE FROM counters WHERE scope = ?", params: [scope] },
    { sql: "DELETE FROM leases WHERE scope = ?", params: [scope] },
    { sql: "DELETE FROM approval_satisfactions WHERE scope = ?", params: [scope] },
    { sql: "DELETE FROM approval_rule_approvers WHERE scope = ?", params: [scope] },
    { sql: "DELETE FROM approval_rules WHERE scope = ?", params: [scope] },
  ]);
  await driver.exec("INSERT INTO search_fts(search_fts) VALUES('rebuild')");
  await driver.exec("INSERT INTO issue_search_fts(issue_search_fts) VALUES('rebuild')");
  await driver.exec(
    "INSERT INTO issue_comment_search_fts(issue_comment_search_fts) VALUES('rebuild')",
  );
}

export async function backdate(driver: SqlDriver, scope: string, selected: number): Promise<void> {
  const now = Math.floor(Date.now() / 1000);
  const updates: SqlStatement[] = [];
  const issueCreated = new Map<number, number>();

  const issues = await driver.query<Row>(
    "SELECT id, doc FROM records WHERE kind = 'issues' AND scope = ? ORDER BY CAST(id AS INTEGER)",
    [scope],
  );
  issues.forEach((row, index) => {
    const number = Number(row.id);
    const doc = JSON.parse(row.doc) as {
      state?: string;
      createdAt?: number;
      updatedAt?: number;
      closedAt?: number;
    };
    const createdAt = now - (issues.length - index) * 5 * 3600 - 6 * 3600;
    const updatedAt = number === selected ? now - 3600 : createdAt + (index % 4) * 1800;
    doc.createdAt = createdAt;
    doc.updatedAt = updatedAt;
    if (doc.state === "closed") doc.closedAt = createdAt + 8 * 3600;
    issueCreated.set(number, createdAt);
    updates.push(update("issues", scope, row.id, doc, createdAt, updatedAt));
  });

  const comments = await driver.query<Row>(
    "SELECT id, doc FROM records WHERE kind = 'comments' AND scope = ? ORDER BY id",
    [scope],
  );
  comments.forEach((row, index) => {
    const doc = JSON.parse(row.doc) as {
      subjectNumber?: number;
      createdAt?: number;
      updatedAt?: number;
    };
    const base = issueCreated.get(Number(doc.subjectNumber)) ?? now - 86_400;
    const at = base + 2 * 3600 + index * 600;
    doc.createdAt = at;
    doc.updatedAt = at;
    updates.push(update("comments", scope, row.id, doc, at, at));
  });

  const pulls = await driver.query<Row>(
    "SELECT id, doc FROM records WHERE kind = 'pulls' AND scope = ? ORDER BY CAST(id AS INTEGER)",
    [scope],
  );
  pulls.forEach((row, index) => {
    const doc = JSON.parse(row.doc) as { createdAt?: number; updatedAt?: number };
    const at = now - (pulls.length - index) * 8 * 3600 - 3600;
    doc.createdAt = at;
    doc.updatedAt = at;
    updates.push(update("pulls", scope, row.id, doc, at, at));
  });

  if (updates.length > 0) await driver.batch(updates);
}
