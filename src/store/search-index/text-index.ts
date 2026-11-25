/**
 * The text index for issues, pulls and comments (0023).
 *
 * The matcher in `lib/search-query.ts` is a projection scan: `String.includes` over a
 * subject's title, body and comments. At the volume an import produces that scan is
 * minutes per query, so this module maintains a trigram FTS5 index over exactly those
 * fields and answers one question — which subjects could contain these terms at all.
 *
 * The statements are built here and appended by `SqlCollection` to the same batch as the
 * record write, which is one rqlite transaction. A comment therefore cannot be visible
 * without being indexed, or indexed after having been deleted.
 */

import type { SqlStatement, SqlValue } from "../sql";
import type {
  CommentRecord,
  IssueRecord,
  PullRecord,
  ReviewCommentRecord,
  Versioned,
} from "../types";

export type SearchField = "title" | "body" | "comment";

/**
 * A writer of the index rows for one collection. `remove` takes the record that is being
 * deleted because a comment's subject number lives on the record, not in its id.
 */
export interface TextIndexer<T> {
  put(record: T): SqlStatement[];
  remove(record: T): SqlStatement[];
}

export const ISSUE_FTS = "issue_search_fts";
export const ISSUE_TABLE = "issue_search";
export const COMMENT_FTS = "issue_comment_search_fts";
export const COMMENT_TABLE = "issue_comment_search";

/** FTS5 treats a quoted string literally; a doubled quote is the escape. */
export function quote(term: string): string {
  return `"${term.replace(/"/g, '""')}"`;
}

export function putIssueFragment(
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

export function removeIssueFragment(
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

export interface CommentFragment {
  scope: string;
  subjectKind: "issue" | "pull";
  subject: string;
  source: 0 | 1;
  id: string;
  author: string;
  at: number;
  text: string;
}

export function putCommentFragment(fragment: CommentFragment): SqlStatement[] {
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

export function removeCommentFragment(fragment: CommentFragment): SqlStatement[] {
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

export function subjectTextIndex<T extends Versioned & { title: string; body: string }>(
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
