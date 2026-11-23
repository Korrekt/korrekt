/**
 * The issue/pull candidate index (0023, 0070).
 *
 * The matcher in `lib/search-query.ts` is a projection scan: `String.includes` over a
 * subject's title, body and comments. At the volume an import produces that scan is
 * minutes per query, so this module maintains a trigram FTS5 index over exactly those
 * fields and answers one question — which subjects could contain these terms at all.
 *
 * It is deliberately not a second matcher. The route still runs `matchesSearchQuery`
 * over the records the index nominates, so qualifiers, negation, ordering and the
 * response shape stay in the code that already owned them.
 *
 * The statements are built here and appended by `SqlCollection` to the same batch as the
 * record write, which is one rqlite transaction. A comment therefore cannot be visible
 * without being indexed, or indexed after having been deleted.
 */

import type { SqlDriver, SqlStatement, SqlValue } from "./sql";
import type {
  CommentRecord,
  IssueRecord,
  PullRecord,
  ReviewCommentRecord,
  Versioned,
} from "./types";

/** The text fields the matcher reads, as `in:` spells them. */
export type SearchField = "title" | "body" | "comment";

/**
 * A writer of the index rows for one collection. `remove` takes the record that is being
 * deleted because a comment's subject number lives on the record, not in its id.
 */
export interface TextIndexer<T> {
  put(record: T): SqlStatement[];
  remove(record: T): SqlStatement[];
}

const ISSUE_FTS = "issue_search_fts";
const ISSUE_TABLE = "issue_search";
const COMMENT_FTS = "issue_comment_search_fts";
const COMMENT_TABLE = "issue_comment_search";

/** FTS5 treats a quoted string literally; a doubled quote is the escape. */
function quote(term: string): string {
  return `"${term.replace(/"/g, '""')}"`;
}

function putIssueFragment(
  kind: "issue" | "pull",
  scope: string,
  subject: string,
  field: "title" | "body",
  text: string,
): SqlStatement[] {
  const key: SqlValue[] = [kind, scope, subject, field];
  const where = "kind = ? AND scope = ? AND subject = ? AND field = ?";
  return [
    {
      sql: `INSERT INTO ${ISSUE_FTS} (${ISSUE_FTS}, rowid, text)
            SELECT 'delete', rowid, text FROM ${ISSUE_TABLE} WHERE ${where}`,
      params: key,
    },
    {
      sql: `INSERT INTO ${ISSUE_TABLE} (kind, scope, subject, field, text)
            VALUES (?, ?, ?, ?, ?)
            ON CONFLICT(kind, scope, subject, field) DO UPDATE SET text = excluded.text`,
      params: [...key, text],
    },
    {
      sql: `INSERT INTO ${ISSUE_FTS} (rowid, text)
            SELECT rowid, text FROM ${ISSUE_TABLE} WHERE ${where}`,
      params: key,
    },
  ];
}

function removeIssueFragment(
  kind: "issue" | "pull",
  scope: string,
  subject: string,
  field: "title" | "body",
): SqlStatement[] {
  const where = "kind = ? AND scope = ? AND subject = ? AND field = ?";
  const key: SqlValue[] = [kind, scope, subject, field];
  return [
    {
      sql: `INSERT INTO ${ISSUE_FTS} (${ISSUE_FTS}, rowid, text)
            SELECT 'delete', rowid, text FROM ${ISSUE_TABLE} WHERE ${where}`,
      params: key,
    },
    { sql: `DELETE FROM ${ISSUE_TABLE} WHERE ${where}`, params: key },
  ];
}

interface CommentFragment {
  scope: string;
  subjectKind: "issue" | "pull";
  subject: string;
  source: 0 | 1;
  id: string;
  author: string;
  at: number;
  text: string;
}

function putCommentFragment(fragment: CommentFragment): SqlStatement[] {
  const where = "scope = ? AND subject_kind = ? AND subject = ? AND source = ? AND id = ?";
  const key: SqlValue[] = [
    fragment.scope,
    fragment.subjectKind,
    fragment.subject,
    fragment.source,
    fragment.id,
  ];
  return [
    {
      sql: `INSERT INTO ${COMMENT_FTS} (${COMMENT_FTS}, rowid, text)
            SELECT 'delete', rowid, text FROM ${COMMENT_TABLE} WHERE ${where}`,
      params: key,
    },
    {
      sql: `INSERT INTO ${COMMENT_TABLE}
              (scope, subject_kind, subject, source, id, author, at, text)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(scope, subject_kind, subject, source, id)
            DO UPDATE SET author = excluded.author, at = excluded.at, text = excluded.text`,
      params: [...key, fragment.author, fragment.at, fragment.text],
    },
    {
      sql: `INSERT INTO ${COMMENT_FTS} (rowid, text)
            SELECT rowid, text FROM ${COMMENT_TABLE} WHERE ${where}`,
      params: key,
    },
  ];
}

function removeCommentFragment(fragment: CommentFragment): SqlStatement[] {
  const where = "scope = ? AND subject_kind = ? AND subject = ? AND source = ? AND id = ?";
  const key: SqlValue[] = [
    fragment.scope,
    fragment.subjectKind,
    fragment.subject,
    fragment.source,
    fragment.id,
  ];
  return [
    {
      sql: `INSERT INTO ${COMMENT_FTS} (${COMMENT_FTS}, rowid, text)
            SELECT 'delete', rowid, text FROM ${COMMENT_TABLE} WHERE ${where}`,
      params: key,
    },
    { sql: `DELETE FROM ${COMMENT_TABLE} WHERE ${where}`, params: key },
  ];
}

function subjectTextIndex<T extends Versioned & { title: string; body: string }>(
  kind: "issue" | "pull",
  scope: string,
): TextIndexer<T> {
  return {
    put: (record) => [
      ...putIssueFragment(kind, scope, record.id, "title", record.title),
      ...putIssueFragment(kind, scope, record.id, "body", record.body),
    ],
    remove: (record) => [
      ...removeIssueFragment(kind, scope, record.id, "title"),
      ...removeIssueFragment(kind, scope, record.id, "body"),
    ],
  };
}

export function issueTextIndex(scope: string): TextIndexer<IssueRecord> {
  return subjectTextIndex<IssueRecord>("issue", scope);
}

export function pullTextIndex(scope: string): TextIndexer<PullRecord> {
  return subjectTextIndex<PullRecord>("pull", scope);
}

export function commentTextIndex(scope: string): TextIndexer<CommentRecord> {
  const fragment = (record: CommentRecord): CommentFragment => ({
    scope,
    subjectKind: record.subjectType,
    subject: String(record.subjectNumber),
    source: 0,
    id: record.id,
    author: record.author.login,
    at: record.updatedAt,
    text: record.body,
  });
  return {
    put: (record) => putCommentFragment(fragment(record)),
    remove: (record) => removeCommentFragment(fragment(record)),
  };
}

export function reviewCommentTextIndex(scope: string): TextIndexer<ReviewCommentRecord> {
  const fragment = (record: ReviewCommentRecord): CommentFragment => ({
    scope,
    subjectKind: "pull",
    subject: String(record.pullNumber),
    source: 1,
    id: record.id,
    author: record.author.login,
    at: record.createdAt,
    text: record.body,
  });
  return {
    put: (record) => putCommentFragment(fragment(record)),
    remove: (record) => removeCommentFragment(fragment(record)),
  };
}

export interface IssueCandidateInput {
  /** Free-text terms from the parser; every one must appear, as the matcher requires. */
  terms: string[];
  /** The matcher's `in:` selection, already reduced to the fields it may read. */
  fields: readonly SearchField[];
  /** Set when `repo:` names exactly one repository, so the query can stay in one scope. */
  scope?: string;
}

export interface ScopeCandidates {
  issues: Set<string>;
  pulls: Set<string>;
}

/**
 * Subjects that could contain every term. `undefined` means the index cannot answer
 * (no terms, a term too short for the trigram tokenizer, or a term carrying a newline)
 * and the caller must fall back to the scan.
 *
 * The answer is a superset of the matcher's: a fragment is searched on its own, while
 * the matcher joins the fields with a newline, so a term that spanned a field boundary
 * would only be found by the scan. A term is produced by splitting a query on whitespace,
 * so that can only happen if it contains a newline itself — which is why that case falls
 * back rather than being guessed at.
 */
export async function searchIssueCandidates(
  driver: SqlDriver,
  input: IssueCandidateInput,
): Promise<Map<string, ScopeCandidates> | undefined> {
  const terms = input.terms.map((term) => term.trim()).filter((term) => term !== "");
  if (terms.length === 0) return undefined;
  if (terms.some((term) => [...term].length < 3)) return undefined;
  if (terms.some((term) => /[\r\n]/.test(term))) return undefined;

  // An upgraded store holds records the index has not derived yet. Scanning is correct
  // and slow; answering from a partial index would be fast and wrong.
  const state = await driver.query<{ complete: number }>(
    "SELECT complete FROM search_index_state WHERE id = 1",
  );
  if (Number(state[0]?.complete ?? 0) !== 1) return undefined;

  const wantText = input.fields.some((field) => field === "title" || field === "body");
  const wantComments = input.fields.includes("comment");
  if (!wantText && !wantComments) return new Map();

  let intersection: Set<string> | undefined;

  for (const term of terms) {
    const match = quote(term);
    const hits = new Set<string>();

    if (wantText) {
      const where = [`${ISSUE_FTS} MATCH ?`];
      const params: SqlValue[] = [match];
      const fields = (["title", "body"] as const).filter((field) => input.fields.includes(field));
      if (fields.length < 2) {
        where.push(`s.field IN (${fields.map(() => "?").join(", ")})`);
        params.push(...fields);
      }
      if (input.scope !== undefined) {
        where.push("s.scope = ?");
        params.push(input.scope);
      }
      const rows = await driver.query<{ kind: string; scope: string; subject: string }>(
        `SELECT s.kind AS kind, s.scope AS scope, s.subject AS subject
           FROM ${ISSUE_FTS} f
           JOIN ${ISSUE_TABLE} s ON s.rowid = f.rowid
          WHERE ${where.join(" AND ")}
          GROUP BY s.kind, s.scope, s.subject`,
        params,
      );
      for (const row of rows) hits.add(keyOf(row.kind, row.scope, row.subject));
    }

    if (wantComments) {
      const where = [`${COMMENT_FTS} MATCH ?`];
      const params: SqlValue[] = [match];
      if (input.scope !== undefined) {
        where.push("c.scope = ?");
        params.push(input.scope);
      }
      const rows = await driver.query<{
        subject_kind: string;
        scope: string;
        subject: string;
      }>(
        `SELECT c.subject_kind AS subject_kind, c.scope AS scope, c.subject AS subject
           FROM ${COMMENT_FTS} f
           JOIN ${COMMENT_TABLE} c ON c.rowid = f.rowid
          WHERE ${where.join(" AND ")}
          GROUP BY c.subject_kind, c.scope, c.subject`,
        params,
      );
      for (const row of rows) hits.add(keyOf(row.subject_kind, row.scope, row.subject));
    }

    if (intersection === undefined) {
      intersection = hits;
    } else {
      for (const key of intersection) if (!hits.has(key)) intersection.delete(key);
    }
    if (intersection.size === 0) break;
  }

  const result = new Map<string, ScopeCandidates>();
  for (const encoded of intersection ?? []) {
    const [kind, scope, subject] = encoded.split("\u0000");
    if (kind === undefined || scope === undefined || subject === undefined) continue;
    let entry = result.get(scope);
    if (!entry) {
      entry = { issues: new Set(), pulls: new Set() };
      result.set(scope, entry);
    }
    if (kind === "issue") entry.issues.add(subject);
    else if (kind === "pull") entry.pulls.add(subject);
  }
  return result;
}

function keyOf(kind: string, scope: string, subject: string): string {
  return `${kind}\u0000${scope}\u0000${subject}`;
}

export interface IndexedComment {
  id: string;
  source: number;
  author: string;
  at: number;
  text: string;
}

/**
 * The comment fragments for one repository's candidate subjects, in the order the
 * matcher appends them: the discussion first, then review comments.
 */
export async function searchIndexedComments(
  driver: SqlDriver,
  input: { scope: string; subjects: Array<{ kind: "issue" | "pull"; subject: string }> },
): Promise<Map<string, IndexedComment[]>> {
  const result = new Map<string, IndexedComment[]>();
  if (input.subjects.length === 0) return result;

  for (const kind of ["issue", "pull"] as const) {
    const subjects = input.subjects
      .filter((entry) => entry.kind === kind)
      .map((entry) => entry.subject);
    // A broad term can nominate thousands of subjects; 500 per statement keeps SQLite's
    // variable limit out of the failure modes, and each subject appears in one chunk so
    // the per-subject order is untouched.
    for (let index = 0; index < subjects.length; index += 500) {
      const chunk = subjects.slice(index, index + 500);
      const rows = await driver.query<{
        subject: string;
        id: string;
        source: number;
        author: string;
        at: number;
        text: string;
      }>(
        `SELECT subject, id, source, author, at, text
           FROM ${COMMENT_TABLE}
          WHERE scope = ? AND subject_kind = ?
            AND subject IN (${chunk.map(() => "?").join(", ")})
          ORDER BY subject ASC, source ASC, at ASC, id ASC`,
        [input.scope, kind, ...chunk],
      );
      for (const row of rows) {
        // Keyed by kind as well as number: `thread()` is per kind, and a fixture is free
        // to give an issue and a pull the same number even though a real sequence does not.
        const key = `${kind}:${row.subject}`;
        const list = result.get(key) ?? [];
        list.push({
          id: row.id,
          source: Number(row.source),
          author: row.author,
          at: Number(row.at),
          text: row.text,
        });
        result.set(key, list);
      }
    }
  }
  return result;
}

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
