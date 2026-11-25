/**
 * Append-only JSONL with an in-memory projection — **a test double, not the store**.
 *
 * Split into the errors both stores share, the collection and the bucket; this barrel is
 * the module the rest of the application imports.
 */

export { Bucket } from "./bucket";
export { JsonlCollection, type SnapshotSection } from "./collection";
export { ConflictError, CorruptStoreError, NotFoundError } from "./errors";
