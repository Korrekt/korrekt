import {
  parseSearchQuery,
  queryTokens,
  type QueryToken,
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

/**
 * The reader's query with some tokens dropped and one clause added, kept in their own
 * spelling: `-foo` stays `-foo` and `label:"a b"` stays one phrase. This is the only way the
 * rail changes a query — it never rebuilds one from the parse.
 */
function rewrite(raw: string, drop: (token: QueryToken) => boolean, extra?: string): string {
  const kept = queryTokens(raw)
    .filter((token) => !drop(token))
    .map((token) => token.text);
  return [...kept, ...(extra ? [extra] : [])].join(" ").trim();
}

/**
 * The query with one facet set to exactly this value, or cleared when it is empty. A
 * repository, a topic, a milestone and an assignee are one answer each: setting the second
 * replaces the first, because two of them would mean "in neither".
 */
export function setFacet(raw: string, qualifier: SearchQualifier, value?: string): string {
  return rewrite(
    raw,
    (token) => token.clause?.qualifier === qualifier,
    value ? clause(qualifier, value) : undefined,
  );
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
  return rewrite(
    raw,
    (token) =>
      token.clause !== undefined &&
      !token.clause.negated &&
      token.clause.qualifier === qualifier &&
      token.clause.value.toLowerCase() === wanted,
    on ? clause(qualifier, value) : undefined,
  );
}

/**
 * The state facet: `is:open` and `is:closed` are the two answers, `state:all` is the
 * third, and the page's default (no clause at all) is open. "All" clears both spellings,
 * because the page, not the dialect, is where "open unless asked" lives.
 */
export function setState(raw: string, state: "open" | "closed" | "all"): string {
  return rewrite(
    raw,
    (token) => token.clause?.qualifier === "is" || token.clause?.qualifier === "state",
    state === "all" ? undefined : clause("is", state),
  );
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

/** Whether the address already holds this clause, so the rail can mark its row. */
export function hasFacet(raw: string, qualifier: SearchQualifier, value: string): boolean {
  return parseSearchQuery(raw).clauses.some(
    (clause) =>
      clause.qualifier === qualifier &&
      !clause.negated &&
      clause.value.toLowerCase() === value.toLowerCase(),
  );
}
