/** Leasing one job, renewing the lease, and recording what a worker reported. */

import type { JobRecord, RepoStore } from "../../store/types";
import { LEASE_SECONDS, runnable } from "./create";
import { rollUp } from "./rollup";

/**
 * Claims one job for a worker. A lease is a *promise to report back*: the worker renews it
 * while it works, and the reaper reclaims it otherwise.
 */
export async function leaseJob(
  store: RepoStore,
  input: { runner: string; leasedBy: string; now: number; onlyRunId?: string },
): Promise<JobRecord | undefined> {
  const queued: JobRecord[] = [];
  for (const job of await store.jobs.list()) {
    if (job.status !== "queued") continue;
    if (input.onlyRunId && job.runId !== input.onlyRunId) continue;
    if (!(await runnable(store, job))) continue;
    queued.push(job);
  }
  const candidates = queued.sort(
    (left, right) => left.runNumber - right.runNumber || left.name.localeCompare(right.name),
  );

  const job = candidates[0];
  if (!job) return undefined;

  const leased: JobRecord = {
    ...job,
    status: "running",
    attempts: job.attempts + 1,
    runner: input.runner,
    leasedBy: input.leasedBy,
    leaseExpiresAt: input.now + LEASE_SECONDS,
    startedAt: job.startedAt ?? input.now,
    version: job.version + 1,
  };
  await store.jobs.put(leased, job.version);

  const run = await store.runs.get(job.runId);
  if (run && run.status === "queued") {
    await store.runs.put(
      { ...run, status: "running", startedAt: input.now, version: run.version + 1 },
      run.version,
    );
  }

  return leased;
}

export async function heartbeat(
  store: RepoStore,
  jobId: string,
  leasedBy: string,
  now: number,
): Promise<boolean> {
  const job = await store.jobs.get(jobId);
  if (!job || job.status !== "running" || job.leasedBy !== leasedBy) return false;
  await store.jobs.put(
    { ...job, leaseExpiresAt: now + LEASE_SECONDS, version: job.version + 1 },
    job.version,
  );
  return true;
}

/**
 * Records a result and rolls the run up. A run is `failure` as soon as one job fails —
 * there is nothing to wait for, and a green run with a red job would be a lie.
 *
 * A job a cancel already settled is reported as it stands: the worker finished its
 * container after being told the run was over, and honouring that report would rewrite a
 * decision with a result nobody asked for (see `cancelRun`).
 */
export async function completeJob(
  store: RepoStore,
  input: {
    jobId: string;
    leasedBy: string;
    conclusion: "success" | "failure" | "cancelled";
    exitCode?: number;
    error?: string;
    now: number;
  },
): Promise<JobRecord | undefined> {
  const job = await store.jobs.get(input.jobId);
  if (!job) return undefined;
  if (job.status === "cancelled") return job;
  if (job.status !== "running" || job.leasedBy !== input.leasedBy) return undefined;

  const updated: JobRecord = {
    ...job,
    status: input.conclusion,
    conclusion: input.conclusion,
    completedAt: input.now,
    ...(input.exitCode !== undefined ? { exitCode: input.exitCode } : {}),
    ...(input.error ? { error: input.error.slice(0, 500) } : {}),
    version: job.version + 1,
  };
  await store.jobs.put(updated, job.version);
  await rollUp(store, job.runId, input.now);
  return updated;
}
