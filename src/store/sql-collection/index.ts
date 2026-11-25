/**
 * Collections over the SQL store (0007).
 *
 * The *semantics* are the ones `JsonlCollection` enforced: compare-and-set on an expected
 * version, a record's version must strictly increase, a duplicate insert is a conflict and
 * a missing delete is not found. Split into the contract, the filters, the collection and
 * the audit collection; this barrel is the module the rest of the application imports.
 */

export { SqlAuditCollection } from "./audit";
export { SqlCollection } from "./collection";
export type { AsyncCollection, LinkRow, SearchDocument, SqlCollectionOptions } from "./contract";
export { filterInSql } from "./filters";
