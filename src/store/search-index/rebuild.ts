import type { SqlDriver, SqlStatement } from "../sql";
import { COMMENT_FTS, COMMENT_TABLE, ISSUE_FTS, ISSUE_TABLE } from "./text-index";

/**
 * The derivation SQL from migration 0007, for `scripts/backfill-search.ts` and for a
 * repair after the index tables were truncated. Kept in step with the migration by
 * `tests/search-index.test.ts`, which rebuilds an index the write path produced and
 * expects the same candidates back.
 */
export function rebuildSearchIndexStatements(): SqlStatement[] {
  const derive = (table: string, fts: string): SqlStatement[] => [
    {
      sql: `INSERT INTO ${table} (scope, subject_kind, subject, source, id, author, at, text)
            SELECT scope,
                   json_extract(doc, '$.subjectType'),
                   CAST(json_extract(doc, '$.subjectNumber') AS TEXT),
                   0,
                   id,
                   json_extract(doc, '$.author.login'),
                   json_extract(doc, '$.updatedAt'),
                   json_extract(doc, '$.body')
              FROM records WHERE kind = 'comments'`,
    },
    {
      sql: `INSERT INTO ${table} (scope, subject_kind, subject, source, id, author, at, text)
            SELECT scope,
                   'pull',
                   CAST(json_extract(doc, '$.pullNumber') AS TEXT),
                   1,
                   id,
                   json_extract(doc, '$.author.login'),
                   json_extract(doc, '$.createdAt'),
                   json_extract(doc, '$.body')
              FROM records WHERE kind = 'reviewComments'`,
    },
    { sql: `INSERT INTO ${fts} (${fts}) VALUES ('rebuild')` },
  ];

  return [
    { sql: `DELETE FROM ${ISSUE_TABLE}` },
    { sql: `DELETE FROM ${COMMENT_TABLE}` },
    {
      sql: `INSERT INTO ${ISSUE_TABLE} (kind, scope, subject, field, text)
            SELECT 'issue', scope, id, 'title', json_extract(doc, '$.title')
              FROM records WHERE kind = 'issues'`,
    },
    {
      sql: `INSERT INTO ${ISSUE_TABLE} (kind, scope, subject, field, text)
            SELECT 'issue', scope, id, 'body', json_extract(doc, '$.body')
              FROM records WHERE kind = 'issues'`,
    },
    {
      sql: `INSERT INTO ${ISSUE_TABLE} (kind, scope, subject, field, text)
            SELECT 'pull', scope, id, 'title', json_extract(doc, '$.title')
              FROM records WHERE kind = 'pulls'`,
    },
    {
      sql: `INSERT INTO ${ISSUE_TABLE} (kind, scope, subject, field, text)
            SELECT 'pull', scope, id, 'body', json_extract(doc, '$.body')
              FROM records WHERE kind = 'pulls'`,
    },
    { sql: `INSERT INTO ${ISSUE_FTS} (${ISSUE_FTS}) VALUES ('rebuild')` },
    ...derive(COMMENT_TABLE, COMMENT_FTS),
    { sql: "UPDATE search_index_state SET complete = 1 WHERE id = 1" },
  ];
}

export interface SearchIndexCounts {
  issues: number;
  pulls: number;
  comments: number;
  reviewComments: number;
}

export async function rebuildSearchIndex(driver: SqlDriver): Promise<SearchIndexCounts> {
  await driver.batch(rebuildSearchIndexStatements());
  return countSearchIndex(driver);
}

export async function countSearchIndex(driver: SqlDriver): Promise<SearchIndexCounts> {
  const rows = await driver.query<{ kind: string; count: number }>(
    `SELECT kind, COUNT(*) AS count FROM records
      WHERE kind IN ('issues', 'pulls', 'comments', 'reviewComments')
      GROUP BY kind`,
  );
  const counts: SearchIndexCounts = { issues: 0, pulls: 0, comments: 0, reviewComments: 0 };
  for (const row of rows) {
    if (row.kind in counts) counts[row.kind as keyof SearchIndexCounts] = Number(row.count);
  }
  return counts;
}
