/**
 * A serialized merge queue.
 *
 * Enqueueing is optimistic: the entry remembers the head it saw, and the worker rechecks
 * the pull request and the protection rules immediately before merging. A push that lands
 * while an entry waits fails that entry rather than merging something nobody reviewed.
 *
 * The worker, the lease and the sweep live beside this file; this is the surface the routes
 * and `src/index.ts` use.
 */

export { MergeQueueError, type MergeQueueService } from "./types";
export {
  MERGE_LEASE_KIND,
  MERGE_LEASE_SECONDS,
  acquireMergeLease,
  type MergeLeaseHandle,
} from "./lease";
export { createMergeQueue } from "./service";
