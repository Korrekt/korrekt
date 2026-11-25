/**
 * Run and job bookkeeping (D39, D41).
 *
 * A run is created from a pipeline at a commit; each job sits in the queue until a worker
 * *leases* it. The lease is what makes scaling safe: a worker that dies stops renewing, and
 * the reaper hands the job back to the queue instead of leaving it "running" forever.
 *
 * Everything here is pure with respect to the clock — `now` is passed in — so the tests do
 * not have to wait for a lease to expire.
 */

export { LEASE_SECONDS, MAX_ATTEMPTS, QUEUE_DEADLINE_SECONDS, createRun } from "./create";
export { completeJob, heartbeat, leaseJob } from "./lease";
export { checkNameFor, recordJobCheck, rollUp } from "./rollup";
export { cancelRun, type CancelOutcome } from "./cancel";
export { reapAll, reapExpired, type ReapOptions, type ReapReport } from "./reap";
export { pruneArtifacts } from "./artifacts";
export {
  RETENTION_DEFAULTS,
  pruneRuns,
  retentionFromEnv,
  runRetention,
  type RetentionPolicy,
  type RetentionReport,
  type RunPruneCounts,
} from "./retention";
