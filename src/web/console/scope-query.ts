import {
  joinQuery,
  parseSearchQuery,
  queryTokens,
  type SearchQualifier,
} from "../../lib/search-query";

/**
 * The cross-repository console's filters are the search dialect, not a second language
 * (0112). A rail link edits the reader's query — `label:bug`, `repo:acme/widgets`,
 * `is:closed`, `assignee:@me` — so what the rail writes and what the box accepts are one
 * syntax, and a filter clicked cannot disagree with a qualifier typed.
 */

/** One value of a facet, as the dialect spells it. A value with a space is quoted. */
function clause(qualifier: SearchQualifier, value: string): string {
  return `${qualifier}:${/\s/.test(value) ? `"${value}"` : value}`;
}

/** The reader's query with the tokens they still want, and one clause appended. */
function append(
  raw: string,
  extra: string,
  drop: (token: ReturnType<typeof queryTokens>[0]) => boolean,
) {
  const kept = queryTokens(raw)
    .filter((token) => !drop(token))
    .map((token) => token.text);
  return [...kept, extra].join(" ");
}

/**
 * The query with one facet set to exactly this value, or cleared when it is empty. A
 * repository, a topic, a milestone and an assignee are one answer each: setting the second
 * replaces the first, because two of them would mean "in neither".
 */
export function setFacet(raw: string, qualifier: SearchQualifier, value?: string): string {
  const rest = joinQuery(queryTokens(raw).filter((token) => token.clause?.qualifier !== qualifier));
  return value ? `${rest} ${clause(qualifier, value)}`.trim() : rest;
}

/**
 * The query with one value of an additive facet turned on or off. An issue may carry two
 * labels, so clicking the second must not unset the first.
 */
export function toggleFacet(
  raw: string,
  qualifier: SearchQualifier,
  value: string,
  on: boolean,
): string {
  const wanted = value.toLowerCase();
  const rest = append(
    raw,
    on ? clause(qualifier, value) : "",
    (token) =>
      token.clause !== undefined &&
      !token.clause.negated &&
      token.clause.qualifier === qualifier &&
      token.clause.value.toLowerCase() === wanted,
  );
  return rest.trim();
}

/**
 * The state facet: `is:open` and `is:closed` are the two answers, `state:all` is the
 * third, and the page's default (no clause at all) is open. "All" clears both spellings,
 * because the page, not the dialect, is where "open unless asked" lives.
 */
export function setState(raw: string, state: "open" | "closed" | "all"): string {
  const rest = joinQuery(
    queryTokens(raw).filter(
      (token) => token.clause?.qualifier !== "is" && token.clause?.qualifier !== "state",
    ),
  );
  if (state === "all") return rest;
  return `${rest} ${clause("is", state)}`.trim();
}

/** The state the address asks for: the clause when it names one, otherwise the default. */
export function stateOf(raw: string): "open" | "closed" | "all" {
  for (const clause of parseSearchQuery(raw).clauses) {
    if (clause.negated) continue;
    const value = clause.value.toLowerCase();
    if (clause.qualifier === "state" && value === "all") return "all";
    if (clause.qualifier === "state" || clause.qualifier === "is") {
      if (value === "open") return "open";
      if (value === "closed" || value === "merged") return "closed";
    }
  }
  return "open";
}

/** The query without its state clause: what the counts are taken over (0097). */
export function withoutState(raw: string): string {
  return joinQuery(
    queryTokens(raw).filter(
      (token) => token.clause?.qualifier !== "is" && token.clause?.qualifier !== "state",
    ),
  );
}

/** Whether the address already holds this clause, so the rail can mark its row. */
export function hasFacet(raw: string, qualifier: SearchQualifier, value: string): boolean {
  return parseSearchQuery(raw).clauses.some(
    (clause) =>
      clause.qualifier === qualifier &&
      !clause.negated &&
      clause.value.toLowerCase() === value.toLowerCase(),
  );
}
