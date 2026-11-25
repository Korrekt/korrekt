/**
 * The collection contract the SQL store satisfies (0007).
 *
 * `Collection` in types.ts is the same shape; the SQL store has no projection, so every
 * method answers a promise. Search documents and link rows are what a write keeps in
 * step with the record, and are declared here because the options carry them.
 */

import type { SqlDriver } from "../sql";
import type { TextIndexer } from "../search-index";
import type { Collection, Versioned } from "../types";

export type AsyncCollection<T extends Versioned> = Collection<T>;

export interface SearchDocument {
  title: string;
  body: string;
}

/**
 * One reference a record's text made, as the write path records it (0071).
 *
 * The collection owns the provenance — its kind and the record's id — because that is what
 * a rewrite has to name to replace exactly its own rows. The caller supplies only what the
 * text said.
 */
export interface LinkRow {
  /** The record the reference is shown on. Issue and pull numbers share one sequence. */
  subjectNumber: number;
  /** Absent means the collection's own repository. */
  targetScope?: string;
  targetNumber: number;
  /** The text asked for a close on merge (0078). */
  closes?: boolean;
}

export interface SqlCollectionOptions<T extends Versioned> {
  driver: SqlDriver;
  kind: string;
  /** `''` for deployment-wide records, the repository key for RepoStore collections. */
  scope: string;
  now: () => number;
  /**
   * Set only for kinds FTS5 indexes (0023). Returning `undefined` removes a stale row,
   * so a record that stops being searchable does not linger in the index.
   */
  search?: (record: T) => SearchDocument | undefined;
  /**
   * Set only for text that can carry references (0071). The rows replace whatever this
   * record recorded before, in the same batch as the record itself: an edit that removes a
   * `#42` must remove the link with it, and a failed write must not leave one behind.
   */
  links?: (record: T) => LinkRow[];
  /**
   * Read at the leader's consistency (0007 store-5). Identity, membership and repository
   * visibility decide who may do what, so a follower's lag must not answer for them:
   * a revoked membership that is still readable for a second is an access control bug.
   */
  strong?: boolean;
  /**
   * The issue/pull candidate index (0070). Its statements join the record write in the
   * same batch, so the index cannot lag the mutation.
   */
  textIndex?: TextIndexer<T>;
}
