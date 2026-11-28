import { isSearchQualifier, type SearchQualifier } from "./qualifiers";
import type { SearchClause, SearchQuery, SearchSort } from "./types";

interface Token {
  /** The token as the parser reads it: quotes removed, the leading `-` kept. */
  value: string;
  /** The token as the query wrote it, quotes and all: a rail edits the reader's spelling. */
  text: string;
  /**
   * True when the token's first colon sat outside quotes. `label:"a b"` is a qualifier;
   * `"label:a b"` is text, because the colon never left the phrase.
   */
  qualifierColon: boolean;
}

function tokenize(raw: string): Token[] {
  const tokens: Token[] = [];
  let value = "";
  let text = "";
  let inQuotes = false;
  let sawColon = false;
  let qualifierColon = false;

  const flush = () => {
    if (value !== "") tokens.push({ value, text, qualifierColon: sawColon && qualifierColon });
    value = "";
    text = "";
    inQuotes = false;
    sawColon = false;
    qualifierColon = false;
  };

  for (const character of raw) {
    if (character === '"') {
      inQuotes = !inQuotes;
      text += character;
      continue;
    }
    if (!inQuotes && /\s/.test(character)) {
      flush();
      continue;
    }
    if (character === ":" && !sawColon) {
      sawColon = true;
      qualifierColon = !inQuotes;
    }
    value += character;
    text += character;
  }
  flush();

  return tokens;
}

/**
 * The clause a token names, or `undefined` when it is free text.
 *
 * One reading, used by the parser and by the token list a rail edits (0112): an unknown
 * *name* (`foo:bar`) is text, which is what GitHub does, while `no:label` is the negation
 * of a qualifier it knows. A token a rail must not read as a filter has to be the same
 * token the search would not read as one.
 */
function readClause(token: Token): SearchClause | undefined {
  let text = token.value;
  let negated = false;
  if (text.startsWith("-") && text.length > 1) {
    negated = true;
    text = text.slice(1);
  }

  const colon = token.qualifierColon ? text.indexOf(":") : -1;
  if (colon <= 0) return undefined;

  const name = text.slice(0, colon).toLowerCase();
  const value = text.slice(colon + 1).trim();

  if (name === "no") {
    const inner = value.toLowerCase();
    return isSearchQualifier(inner) ? { qualifier: inner, value: "", negated: true } : undefined;
  }

  return isSearchQualifier(name) ? { qualifier: name, value, negated } : undefined;
}

function readSort(clauses: readonly SearchClause[]): SearchSort | null {
  for (let index = clauses.length - 1; index >= 0; index--) {
    const clause = clauses[index];
    if (!clause || clause.qualifier !== "sort") continue;
    const match = /^(created|updated|comments)(?:[-_](asc|desc))?$/i.exec(clause.value);
    if (!match) return null;
    const field = match[1]?.toLowerCase() as SearchSort["field"];
    const explicit = match[2]?.toLowerCase();
    // GitHub writes `sort:created-asc`; a leading minus (`-sort:created`) is the other
    // spelling people reach for, and for an ordering it can only mean ascending.
    const direction: SearchSort["direction"] =
      explicit === "asc" || explicit === "desc" ? explicit : clause.negated ? "asc" : "desc";
    return { field, direction };
  }
  return null;
}

export function parseSearchQuery(raw: string): SearchQuery {
  const terms: string[] = [];
  const clauses: SearchClause[] = [];

  for (const token of tokenize(raw)) {
    const clause = readClause(token);
    if (clause) {
      clauses.push(clause);
      continue;
    }
    // Free text keeps the spelling the parser has always used: a plain term loses its
    // negation marker (negation of free text is not a thing here), while a `name:value`
    // with an unknown name is searched for whole, dash and all.
    const negated = token.value.startsWith("-") && token.value.length > 1;
    const body = negated ? token.value.slice(1) : token.value;
    const colon = token.qualifierColon ? body.indexOf(":") : -1;
    terms.push(colon > 0 ? token.value : body);
  }

  return { raw, terms, clauses, text: terms.join(" "), sort: readSort(clauses) };
}

/** One token of a query: its exact spelling, and the clause it names when it names one. */
export interface QueryToken {
  text: string;
  clause?: SearchClause;
}

/**
 * The query's tokens, for a surface that edits one facet and leaves the rest alone (0112).
 *
 * A rail that narrows by repository or label sets one clause per link, so it has to remove
 * one clause from what the reader typed and keep the rest verbatim. Rebuilding from the
 * parsed query cannot do that: `-foo` would come back as `foo`, and `label:"a b"` would
 * come back as two words. Handing back the original text of every token keeps the spelling,
 * and reading each token here keeps the syntax.
 */
export function queryTokens(raw: string): QueryToken[] {
  return tokenize(raw).map((token) => {
    const clause = readClause(token);
    return clause ? { text: token.text, clause } : { text: token.text };
  });
}

/** The tokens written back as one query string, which is what a link carries. */
export function joinQuery(tokens: readonly QueryToken[]): string {
  return tokens.map((token) => token.text).join(" ");
}

export function queryValues(
  query: SearchQuery,
  qualifier: SearchQualifier,
): { positive: string[]; negative: string[] } {
  const positive: string[] = [];
  const negative: string[] = [];
  for (const clause of query.clauses) {
    if (clause.qualifier !== qualifier) continue;
    (clause.negated ? negative : positive).push(clause.value);
  }
  return { positive, negative };
}

export function hasQualifier(query: SearchQuery, qualifier: SearchQualifier): boolean {
  return query.clauses.some((clause) => clause.qualifier === qualifier);
}

/**
 * `@me` and bare `me` are the viewer's login, which is a fact only the caller has. A
 * caller that does not pass a viewer gets `undefined`, and the clause then matches
 * nothing rather than everyone.
 */
export function resolveLogin(value: string, viewer: string | null | undefined): string | undefined {
  const login = value.startsWith("@") ? value.slice(1) : value;
  if (login === "") return undefined;
  if (login.toLowerCase() === "me") return viewer ?? undefined;
  return login;
}
