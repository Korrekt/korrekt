/** The collection contract every record store satisfies, and the filters pages use. */

import type { Versioned } from "./core";

/**
 * How a list route narrows a collection (performance.md).
 *
 * Declared once so `listPage` and `count` evaluate the same predicate: a page and its
 * total cannot describe different sets. A route that cannot express its query as one of
 * these fields does not build a partial one — it scans `list()`, exactly as before.
 */
export interface RecordFilter {
  /** Exact equality on `state`; absent for `state=all`. */
  state?: string;
  /**
   * Every state except this one. A pull request is `open`, `closed` or `merged` and
   * GitHub's `closed` bucket holds the last two, so the route says `not open`.
   */
  stateNot?: string;
  /** Every one of these names must be on the record. Compared case-insensitively. */
  labels?: readonly string[];
  /** A milestone number, or `none` for records that carry no milestone. */
  milestone?: number | "none";
  /** An assignee login, or `none` for records with no assignees. */
  assignee?: string | "none";
  /** The author's login. */
  author?: string;
  /** A pull request's head branch, as the route resolved it. */
  head?: string;
  /** A pull request's base branch. */
  base?: string;
}

/** The field and direction a list route orders by. */
export interface RecordOrder {
  field: "createdAt" | "updatedAt" | "commentCount";
  direction: "asc" | "desc";
}

export interface ListPage {
  limit: number;
  offset: number;
  filter: RecordFilter;
  order: RecordOrder;
}

/**
 * A collection of versioned records.
 *
 * Asynchronous because the store is remote (0007): a replica holds no projection to read
 * from, so every access is a query. The semantics are unchanged — compare-and-set on an
 * expected version, strictly increasing versions, a duplicate insert is a conflict.
 */
export interface Collection<T extends Versioned> {
  get(id: string): Promise<T | undefined>;
  list(): Promise<T[]>;
  /** The named records, in the collection's own order. One read, not one per id. */
  listByIds(ids: readonly string[]): Promise<T[]>;
  /** `expectedVersion` 0 means "must not exist"; undefined means "no check". */
  put(record: T, expectedVersion?: number): Promise<T>;
  delete(id: string, expectedVersion?: number): Promise<void>;
  nextVersion(id: string): Promise<number>;
  has(id: string): Promise<boolean>;
  size(): Promise<number>;
  /**
   * One page of the records a filter selects, ordered exactly as the route's in-memory
   * sort ordered the same records, without loading the ones before the page. Absent when
   * a store cannot narrow itself; the route then reads `list()` and slices it.
   */
  listPage?(page: ListPage): Promise<T[]>;
  /** How many records `listPage` would page through for the same filter. */
  count?(filter?: RecordFilter): Promise<number>;
}
