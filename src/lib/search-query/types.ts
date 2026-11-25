import type { SearchQualifier } from "./qualifiers";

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
