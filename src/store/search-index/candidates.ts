/**
 * The candidate half of the index (0070): which subjects could match, and the comment
 * fragments the matcher needs for the ones it nominated.
 *
 * It is deliberately not a second matcher. The route still runs `matchesSearchQuery`
 * over the records the index nominates, so qualifiers, negation, ordering and the
 * response shape stay in the code that already owned them.
 */

import type { SqlDriver, SqlValue } from "../sql";
import {
  COMMENT_FTS,
  COMMENT_TABLE,
  ISSUE_FTS,
  ISSUE_TABLE,
  quote,
  type SearchField,
} from "./text-index";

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
