import { isSearchQualifier, type SearchQualifier } from "./qualifiers";
import type { SearchClause, SearchQuery, SearchSort } from "./types";

interface Token {
  value: string;
  /**
   * True when the token's first colon sat outside quotes. `label:"a b"` is a qualifier;
   * `"label:a b"` is text, because the colon never left the phrase.
   */
  qualifierColon: boolean;
}

function tokenize(raw: string): Token[] {
  const tokens: Token[] = [];
  let value = "";
  let inQuotes = false;
  let sawColon = false;
  let qualifierColon = false;

  const flush = () => {
    if (value !== "") tokens.push({ value, qualifierColon: sawColon && qualifierColon });
    value = "";
    inQuotes = false;
    sawColon = false;
    qualifierColon = false;
  };

  for (const character of raw) {
    if (character === '"') {
      inQuotes = !inQuotes;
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
  }
  flush();

  return tokens;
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
    let text = token.value;
    let negated = false;
    if (text.startsWith("-") && text.length > 1) {
      negated = true;
      text = text.slice(1);
    }

    const colon = token.qualifierColon ? text.indexOf(":") : -1;
    if (colon <= 0) {
      terms.push(text);
      continue;
    }

    const name = text.slice(0, colon).toLowerCase();
    const value = text.slice(colon + 1).trim();

    if (name === "no") {
      const inner = value.toLowerCase();
      if (isSearchQualifier(inner)) clauses.push({ qualifier: inner, value: "", negated: true });
      else terms.push(token.value);
      continue;
    }

    if (!isSearchQualifier(name)) {
      // What GitHub does with `foo:bar`: it searches for the string. Keeping it as text
      // means a typo narrows nothing, instead of impersonating a filter nobody applied.
      terms.push(token.value);
      continue;
    }

    clauses.push({ qualifier: name, value, negated });
  }

  return { raw, terms, clauses, text: terms.join(" "), sort: readSort(clauses) };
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
