/** Stopping a run (D41), which is the one way a queued or running run becomes final. */

import type { JobRecord, RepoStore, RunRecord } from "../../store/types";
import { recordJobCheck } from "./rollup";

export type CancelOutcome =
  | { kind: "cancelled"; run: RunRecord; jobs: JobRecord[] }
  | { kind: "finished"; run: RunRecord }
  | { kind: "missing" };

/**
 * Stops a run (D41): a queued run immediately, a running one as far as the forge can —
 * it does not execute build code, so the container of a running job keeps going until its
 * worker stops it. What the forge can do is settle the record, which is what a merge gate
 * and a page read: every unfinished job becomes `cancelled`, and the run is `cancelled`.
 *
 * The alternative is the state this replaces: a run that must finish before anyone may
 * merge, with no way to make it finish.
 *
 * A finished run is refused rather than rewritten — history is not editable — and the
 * caller turns that into a 409.
 */
export async function cancelRun(
  store: RepoStore,
  input: { runId: string; now: number; reason?: string; publicUrl?: string },
): Promise<CancelOutcome> {
  const run = await store.runs.get(input.runId);
  if (!run) return { kind: "missing" };
  if (run.status !== "queued" && run.status !== "running") return { kind: "finished", run };

  const reason = input.reason ?? "The run was cancelled.";
  const settled: JobRecord[] = [];
  for (const job of await store.jobs.list()) {
    if (job.runId !== run.id || (job.status !== "queued" && job.status !== "running")) continue;

    const cancelled: JobRecord = {
      ...job,
      status: "cancelled",
      conclusion: "cancelled",
      completedAt: input.now,
      error: reason,
      // The lease died with the job: `heartbeat` refuses a job that is not running, and
      // the reaper only requeues one, so neither can bring this back.
      leaseExpiresAt: undefined,
      version: job.version + 1,
    };
    await store.jobs.put(cancelled, job.version);
    settled.push(cancelled);
  }

  const cancelledRun: RunRecord = {
    ...run,
    status: "cancelled",
    completedAt: run.completedAt ?? input.now,
    version: run.version + 1,
  };
  await store.runs.put(cancelledRun, run.version);

  // Written here rather than by the route, so a cancel from a button, from `gh`, or from a
  // future scheduled path all answer the required check the same way.
  for (const job of settled) {
    await recordJobCheck(store, job, {
      now: input.now,
      ...(input.publicUrl ? { publicUrl: input.publicUrl } : {}),
    });
  }

  return { kind: "cancelled", run: cancelledRun, jobs: settled };
}
