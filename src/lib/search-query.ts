/**
 * One parser for GitHub-style search syntax (D27), shared by REST search, GraphQL search
 * and the server-rendered dashboards.
 *
 * The bug this file exists to prevent: a qualifier the resolver did not recognise was
 * folded into the free text, so `assignee:octocat` searched for the literal string and
 * matched nothing, while a half-understood qualifier could be dropped and match
 * everything. Here an unknown *name* (`foo:bar`) stays free text, which is what GitHub
 * does, but a known qualifier is always evaluated — and a subject that cannot answer it
 * does not match.
 *
 * No Hono, React or DOM imports: the API tier and the web tier both import this, and it
 * must stay usable from either.
 */

export const SEARCH_QUALIFIERS = [
  "is",
  "state",
  "author",
  "assignee",
  "mentions",
  "review-requested",
  "reviewed-by",
  "label",
  "milestone",
  // GitHub's repository qualifier is `topic:`, singular, even though a repository has a
  // list of them — and that is what `gh search repos --topic` sends.
  "topic",
  "repo",
  "archived",
  "org",
  "user",
  "type",
  "sort",
  "in",
] as const;

export type SearchQualifier = (typeof SEARCH_QUALIFIERS)[number];

const QUALIFIER_NAMES: ReadonlySet<string> = new Set(SEARCH_QUALIFIERS);

export function isSearchQualifier(name: string): name is SearchQualifier {
  return QUALIFIER_NAMES.has(name);
}

export interface SearchClause {
  qualifier: SearchQualifier;
  /** Everything after the first colon, quotes removed. Empty for `no:label`. */
  value: string;
  /** `-label:x`, `no:label` and `-no:label` all land here. */
  negated: boolean;
}

export interface SearchSort {
  field: "created" | "updated" | "comments";
  direction: "asc" | "desc";
}

export interface SearchQuery {
  raw: string;
  /** Free-text terms. Every term must appear, in any searched field. */
  terms: string[];
  clauses: SearchClause[];
  /** The terms joined, for logging and display. */
  text: string;
  /** `sort:` as an ordering, or null when the query carries none we understand. */
  sort: SearchSort | null;
}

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

export type SearchSubjectKind = "issue" | "pull" | "repository";

/**
 * The facts a single record can offer. A field left undefined means "this projection
 * does not hold it", not "empty": an issue search subject has no `requestedReviewers`,
 * so `review-requested:` must not match an issue by accident.
 */
export interface SearchSubject {
  kind: SearchSubjectKind;
  /** Full repository key, `owner/name`. */
  repo?: string;
  title?: string;
  body?: string;
  comments?: string[];
  topics?: string[];
  /** `open`, `closed` or `merged`, as the projection spells them. */
  state?: string;
  draft?: boolean;
  /**
   * A fact about the repository the record lives in, not about the record. It is here
   * because `gh status` sends `archived:false` in every section's query; leaving the
   * qualifier unknown would fold it into the free text and match nothing at all.
   */
  archived?: boolean;
  author?: string;
  assignees?: string[];
  labels?: string[];
  milestone?: string;
  milestoneNumber?: number;
  mentions?: string[];
  requestedReviewers?: string[];
  reviewedBy?: string[];
  createdAt?: number;
  updatedAt?: number;
  commentCount?: number;
}

export interface MatchOptions {
  /** Login `@me` resolves to. Without one, `@me` matches nothing. */
  viewer?: string | null;
}

const TEXT_FIELDS: Record<SearchSubjectKind, readonly string[]> = {
  issue: ["title", "body", "comments"],
  pull: ["title", "body", "comments"],
  // Repository search reads name/description/topics. A README is not in the projection
  // (`RepositoryMeta` has no readme), so `in:readme` cannot be answered.
  repository: ["name", "description", "topics", "readme"],
};

export function textFields(query: SearchQuery, kind: SearchSubjectKind): readonly string[] | null {
  const chosen = query.clauses
    .filter((clause) => clause.qualifier === "in" && !clause.negated)
    .map((clause) => clause.value.toLowerCase());
  if (chosen.length === 0) return TEXT_FIELDS[kind];
  const allowed = new Set(TEXT_FIELDS[kind]);
  for (const field of chosen) if (!allowed.has(field)) return null;
  return chosen;
}

function fieldText(subject: SearchSubject, field: string): string[] | undefined {
  switch (field) {
    case "title":
    case "name":
      return subject.title === undefined ? undefined : [subject.title];
    case "body":
    case "description":
      return subject.body === undefined ? undefined : [subject.body];
    case "comments":
      return subject.comments;
    case "topics":
      return subject.topics;
    default:
      // `readme`, and anything a later GitHub dialect adds, is not modelled.
      return undefined;
  }
}

function includesLogin(
  logins: string[] | undefined,
  value: string,
  viewer: string | null | undefined,
): boolean {
  const wanted = resolveLogin(value, viewer);
  if (!wanted || !logins) return false;
  const lower = wanted.toLowerCase();
  return logins.some((login) => login.toLowerCase() === lower);
}

function testIs(value: string, subject: SearchSubject): boolean {
  switch (value) {
    case "open":
      return subject.state === "open";
    case "closed":
      // A merged pull request is closed too, as on GitHub.
      return subject.state === "closed" || subject.state === "merged";
    case "merged":
      return subject.state === "merged";
    case "unmerged":
      return subject.state === "closed";
    case "issue":
      return subject.kind === "issue";
    case "pr":
    case "pull":
      return subject.kind === "pull";
    case "draft":
      return subject.draft === true;
    default:
      return false;
  }
}

function testState(value: string, subject: SearchSubject): boolean {
  switch (value) {
    case "all":
      return true;
    case "open":
      return subject.state === "open";
    case "closed":
      return subject.state === "closed" || subject.state === "merged";
    case "merged":
      return subject.state === "merged";
    default:
      return false;
  }
}

/**
 * The raw truth of one clause, before negation. `undefined` means the subject cannot
 * answer the qualifier at all — the projection has no such field (a pull request has no
 * labels here) — and the caller treats that as "no match" whether or not the clause is
 * negated. Answering `true` for a negated clause on missing data would be the same
 * match-everything bug in a different direction.
 */
function testClause(
  clause: SearchClause,
  subject: SearchSubject,
  options: MatchOptions,
): boolean | undefined {
  const value = clause.value.toLowerCase();
  switch (clause.qualifier) {
    case "is":
      return value === "issue" || value === "pr" || value === "pull"
        ? testIs(value, subject)
        : subject.state === undefined
          ? undefined
          : testIs(value, subject);
    case "state":
      if (value === "all") return true;
      return subject.state === undefined ? undefined : testState(value, subject);
    case "type":
      return value === "issue"
        ? subject.kind === "issue"
        : value === "pr" || value === "pull"
          ? subject.kind === "pull"
          : false;
    case "author": {
      if (subject.author === undefined) return undefined;
      const wanted = resolveLogin(clause.value, options.viewer);
      return wanted !== undefined && subject.author.toLowerCase() === wanted.toLowerCase();
    }
    case "assignee":
      return includesLogin(subject.assignees, clause.value, options.viewer);
    case "mentions":
      return includesLogin(subject.mentions, clause.value, options.viewer);
    case "review-requested":
      return includesLogin(subject.requestedReviewers, clause.value, options.viewer);
    case "reviewed-by":
      return includesLogin(subject.reviewedBy, clause.value, options.viewer);
    case "label":
      if (!subject.labels) return undefined;
      if (clause.value === "") return subject.labels.length > 0;
      return subject.labels.some((label) => label.toLowerCase() === value);
    case "topic":
      if (!subject.topics) return undefined;
      if (clause.value === "") return subject.topics.length > 0;
      return subject.topics.some((topic) => topic.toLowerCase() === value);
    case "milestone": {
      if (subject.milestone === undefined && subject.milestoneNumber === undefined) {
        return undefined;
      }
      const has =
        (subject.milestone !== undefined && subject.milestone !== "") ||
        (subject.milestoneNumber ?? 0) > 0;
      if (clause.value === "" || clause.value === "*") return has;
      if ((subject.milestone ?? "").toLowerCase() === value) return true;
      return (
        subject.milestoneNumber !== undefined && String(subject.milestoneNumber) === clause.value
      );
    }
    case "repo":
      return subject.repo === undefined ? undefined : subject.repo.toLowerCase() === value;
    case "archived": {
      // Nothing but `true`/`false` is an answer; anything else cannot be checked, and a
      // subject that cannot answer matches nothing rather than everything.
      if (subject.archived === undefined) return undefined;
      if (value === "true") return subject.archived;
      if (value === "false") return !subject.archived;
      return undefined;
    }
    case "org":
    case "user": {
      // The owner segment is the namespace. The projection does not record whether it
      // is a user or a group, so both spellings mean "owned by this namespace".
      const owner = subject.repo?.split("/")[0];
      return owner === undefined ? undefined : owner.toLowerCase() === value;
    }
    case "in":
    case "sort":
      return true;
  }
}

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
