/**
 * Returning expired leases to the queue, and failing what nobody ever took (D41, D7).
 *
 * Everything here is pure with respect to the clock — `now` is passed in — so the tests do
 * not have to wait for a lease to expire.
 */

import { log } from "../../lib/logger";
import type { JobRecord, RepoStore, Store } from "../../store/types";
import { MAX_ATTEMPTS, QUEUE_DEADLINE_SECONDS, runnableSiblings } from "./create";
import { recordJobCheck, rollUp } from "./rollup";

/**
 * Returns expired leases to the queue. A job that has already been attempted the maximum
 * number of times is failed instead: a job that keeps killing its worker would otherwise
 * ping-pong forever.
 *
 * A job that sat `queued` past the queue deadline is failed too, because a lease only
 * covers a worker that took the job — nobody taking it is the other half of "it cannot
 * hang forever".
 */
export interface ReapOptions {
  /** Seconds a runnable job may wait for a worker. Defaults to `QUEUE_DEADLINE_SECONDS`. */
  queueDeadlineSeconds?: number;
  /** Where a failed job's check points. Absent in tests that read only the store. */
  publicUrl?: string;
}

export async function reapExpired(
  store: RepoStore,
  now: number,
  options: ReapOptions = {},
): Promise<{ requeued: number; failed: number }> {
  const deadline = options.queueDeadlineSeconds ?? QUEUE_DEADLINE_SECONDS;
  let requeued = 0;
  let failed = 0;

  // Grouped once: a pass is O(jobs), not O(jobs²), and a reaper runs on a timer over every
  // repository rather than once per worker poll.
  const jobs = await store.jobs.list();
  const byRun = new Map<string, JobRecord[]>();
  for (const job of jobs) {
    const bucket = byRun.get(job.runId);
    if (bucket) bucket.push(job);
    else byRun.set(job.runId, [job]);
  }

  const fail = async (job: JobRecord, error: string) => {
    const current = await store.jobs.put(
      {
        ...job,
        status: "failure",
        conclusion: "failure",
        completedAt: now,
        error,
        leaseExpiresAt: undefined,
        runner: undefined,
        leasedBy: undefined,
        version: job.version + 1,
      },
      job.version,
    );
    failed++;
    await recordJobCheck(store, current, {
      now,
      ...(options.publicUrl ? { publicUrl: options.publicUrl } : {}),
    });
    await rollUp(store, job.runId, now);
  };

  for (const job of jobs) {
    if (job.status === "queued") {
      const siblings = byRun.get(job.runId) ?? [];
      // A job whose `needs` have not succeeded is not a missing worker: its wait has not
      // begun. Measuring from when it could first have been taken keeps a slow dependency
      // from reading as an absent one.
      if (!runnableSiblings(siblings, job)) continue;
      const runCreatedAt = (await store.runs.get(job.runId))?.createdAt ?? 0;
      if (now - queueWaitStartedAt(siblings, job, runCreatedAt) <= deadline) continue;

      await fail(
        job,
        job.attempts === 0
          ? `no worker leased this job within ${deadline} seconds`
          : `no worker re-leased this job within ${deadline} seconds of its last attempt`,
      );
      continue;
    }

    if (job.status !== "running" || (job.leaseExpiresAt ?? 0) > now) continue;

    const giveUp = job.attempts >= MAX_ATTEMPTS;
    const current = await store.jobs.put(
      {
        ...job,
        status: giveUp ? "failure" : "queued",
        ...(giveUp
          ? {
              conclusion: "failure" as const,
              completedAt: now,
              error: `no worker reported within the lease (${job.attempts} attempts)`,
            }
          : {}),
        leaseExpiresAt: undefined,
        runner: undefined,
        leasedBy: undefined,
        version: job.version + 1,
      },
      job.version,
    );

    if (giveUp) {
      failed++;
      await recordJobCheck(store, current, {
        now,
        ...(options.publicUrl ? { publicUrl: options.publicUrl } : {}),
      });
    } else requeued++;
    await rollUp(store, job.runId, now);
  }

  return { requeued, failed };
}

/**
 * When a queued job's wait for a worker started: the run's creation, the last of its
 * `needs` finishing, or its own last attempt — whichever is latest. Every one of those is
 * already on a record, so the deadline needs no extra field to persist (D7); and none of
 * them is earlier than the moment a worker could first have taken the job, so the reaper
 * never fails one it merely read too soon.
 */
function queueWaitStartedAt(siblings: JobRecord[], job: JobRecord, runCreatedAt: number): number {
  let since = runCreatedAt;
  if (job.startedAt !== undefined) since = Math.max(since, job.startedAt);
  for (const need of job.needs) {
    const sibling = siblings.find((candidate) => candidate.name === need);
    if (sibling?.completedAt !== undefined) since = Math.max(since, sibling.completedAt);
  }
  return since;
}

export interface ReapReport {
  repositories: number;
  requeued: number;
  failed: number;
}

/**
 * One reaper pass over every repository (D41, D7).
 *
 * `reapExpired` is reached from the lease route, which is the right moment for the
 * repository a worker just polled and the *only* moment it used to happen — so a queue
 * nobody polls never aged, and the check a required status waits on stayed pending
 * forever. The writer's timer calls this instead, because exactly one process may write
 * (D12) and housekeeping must not depend on a worker being alive.
 */
export async function reapAll(
  store: Store,
  input: { now: number; publicUrl?: string; queueDeadlineSeconds?: number },
): Promise<ReapReport> {
  const report: ReapReport = { repositories: 0, requeued: 0, failed: 0 };

  for (const meta of await store.repositories.list()) {
    try {
      const counts = await reapExpired(store.repo(meta.key), input.now, {
        ...(input.queueDeadlineSeconds !== undefined
          ? { queueDeadlineSeconds: input.queueDeadlineSeconds }
          : {}),
        ...(input.publicUrl ? { publicUrl: input.publicUrl } : {}),
      });
      report.repositories++;
      report.requeued += counts.requeued;
      report.failed += counts.failed;
    } catch (error) {
      // One unreadable repository must not stop the pass for the rest.
      log.warn("reaping failed for repository", { repo: meta.key, error });
    }
  }

  if (report.requeued > 0 || report.failed > 0) {
    log.info("reaper settled jobs", {
      repositories: report.repositories,
      requeued: report.requeued,
      failed: report.failed,
    });
  }
  return report;
}
