/**
 * The errors a collection raises, shared by the JSONL double and the SQL store.
 *
 * A route that handles a conflict does not care which store raised it, so both import
 * these names from here rather than each defining its own.
 */

/**
 * Append-only JSONL with an in-memory projection — **a test double, not the store**.
 *
 * The application's store is SQL (0007), created in `src/index.ts` from `createSqlStore`.
 * This implementation survives because route tests want a store that needs no container
 * and no migrations, and rewriting them all at once would hide behaviour changes behind a
 * mechanical edit. It implements the same async `Collection` contract, so a test proves
 * the route's logic rather than the double's.
 *
 * It shares `ConflictError`/`NotFoundError` with the SQL collections on purpose: a route
 * that handles a conflict does not care which store raised it.
 *
 * Every mutation is appended and fsynced before it is visible, so a process
 * that dies mid-request loses at most the request that was in flight. The
 * snapshot is written to a temporary file and renamed, which is atomic on one
 * filesystem; it records the log offset so boot reads the snapshot and then
 * only the tail.
 *
 * Logs are never truncated. A snapshot is a cache, not a replacement: disk
 * growth is the price of never having a window where the snapshot and the log
 * disagree. At this product's scale that is a few megabytes.
 */

export class ConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConflictError";
  }
}

export class CorruptStoreError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CorruptStoreError";
  }
}

export class NotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NotFoundError";
  }
}
