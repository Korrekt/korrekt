import type { SqlValue } from "../sql";
import type { RecordFilter, RecordOrder } from "../types";

/**
 * The fields a `RecordOrder` can name, as SQL.
 *
 * The two timestamps read the columns, not the document: `stamps()` writes a record's own
 * `createdAt`/`updatedAt` into them, `list()` already orders by `updated_at`, and reading
 * an integer column is what keeps a 100k-row page from parsing every document to sort it.
 * `commentCount` has no column, so it is the one expression.
 */
export const ORDER_FIELDS = {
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
export function recordWhere(filter: RecordFilter): { clauses: string[]; params: SqlValue[] } {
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

export type SqlParams = ReadonlyArray<SqlValue>;
