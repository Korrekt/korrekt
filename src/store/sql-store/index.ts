/**
 * The store on rqlite (0007).
 *
 * Split into the shapes, the repository factory, the counters, the leases and the
 * wiring; this barrel is the module the rest of the application imports.
 */

export { auditStatement } from "./audit";
export { LeaseTable, type ClaimOptions, type LeaseInput, type LeaseRow } from "./leases";
export { createSqlStore } from "./store";
export type {
  AllocateKind,
  SearchHit,
  SearchInput,
  SqlRepoStore,
  SqlStore,
  SqlStoreOptions,
} from "./types";
