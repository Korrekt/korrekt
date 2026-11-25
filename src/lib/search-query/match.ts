import { fieldText, testClause, textFields } from "./subject";
import type { MatchOptions, SearchQuery, SearchSubject } from "./types";

/**
 * Does one record satisfy the whole query? `in:` and `sort:` are not filters, so they are
 * handled outside this loop (field selection and ordering respectively).
 */
export function matchesSearchQuery(
  query: SearchQuery,
  subject: SearchSubject,
  options: MatchOptions = {},
): boolean {
  for (const clause of query.clauses) {
    if (clause.qualifier === "in" || clause.qualifier === "sort") continue;
    const hit = testClause(clause, subject, options);
    if (hit === undefined) return false;
    // Negation flips the clause: `-label:bug` keeps what lacks the label.
    if (hit === clause.negated) return false;
  }

  if (query.terms.length === 0) return true;

  const fields = textFields(query, subject.kind);
  if (!fields) return false;

  const haystacks: string[] = [];
  for (const field of fields) {
    const text = fieldText(subject, field);
    if (text) haystacks.push(...text);
  }
  const haystack = haystacks.join("\n").toLowerCase();
  return query.terms.every((term) => haystack.includes(term.toLowerCase()));
}

/**
 * Ordering for the results a caller kept. Without a usable `sort:` the default is the
 * most recently updated first, which is what every list on GitHub does.
 */
export function compareSubjects(
  query: SearchQuery,
  left: SearchSubject,
  right: SearchSubject,
): number {
  const sort = query.sort ?? { field: "updated" as const, direction: "desc" as const };
  const pick = (subject: SearchSubject) =>
    sort.field === "created"
      ? (subject.createdAt ?? 0)
      : sort.field === "comments"
        ? (subject.commentCount ?? 0)
        : (subject.updatedAt ?? 0);
  const difference = pick(right) - pick(left);
  return sort.direction === "asc" ? -difference : difference;
}
