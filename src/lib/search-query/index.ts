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

export { SEARCH_QUALIFIERS, isSearchQualifier, type SearchQualifier } from "./qualifiers";
export {
  type MatchOptions,
  type SearchClause,
  type SearchQuery,
  type SearchSort,
  type SearchSubject,
  type SearchSubjectKind,
} from "./types";
export {
  hasQualifier,
  joinQuery,
  parseSearchQuery,
  queryTokens,
  queryValues,
  resolveLogin,
  type QueryToken,
} from "./parse";
export { textFields } from "./subject";
export { compareSubjects, matchesSearchQuery } from "./match";
