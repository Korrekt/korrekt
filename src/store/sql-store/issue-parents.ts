/**
 * The subtask relation on the SQL store (0093): one row per child, naming its parent.
 *
 * The collection is declared here, beside its wiring, and merged into `SqlRepoStore`
 * rather than written into `types.ts`: the relation is additive, so a store built without
 * this module has no parents — the same answer as a repository with no subtasks.
 */

import type { AsyncCollection } from "../sql-collection";
import type { IssueParentRecord, Versioned } from "../types";

declare module "./types" {
  interface SqlRepoStore {
    /** Which issue's subtask this one is (0093). */
    readonly issueParents: AsyncCollection<IssueParentRecord>;
  }
}

type ScopeFactory = <T extends Versioned>(kind: string) => AsyncCollection<T>;

/** The kind is the property name, as every other collection's is. */
export function parentCollection(scoped: ScopeFactory): AsyncCollection<IssueParentRecord> {
  return scoped<IssueParentRecord>("issueParents");
}
