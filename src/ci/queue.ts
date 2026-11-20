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

import type {
  JobRecord,
  RepoStore,
  RunRecord,
  RunStatus,
} from "../store/types";
import { rmSync } from "node:fs";

import type { Pipeline } from "./config";

export const LEASE_SECONDS = 120;
export const MAX_ATTEMPTS = 3;

export function createRun(
  store: RepoStore,
  input: {
    repo: string;
    sha: string;
    ref: string;
    event: RunRecord["event"];
    pipeline: Pipeline;
    createdBy: string;
    now: number;
  },
): RunRecord {
  // Runs are the natural heartbeat of a repository, so this is where old artifacts go.
  pruneArtifacts(store, input.now);

  const number = store.allocate("run");
  const run: RunRecord = {
    id: crypto.randomUUID(),
    version: 1,
    repo: input.repo,
    number,
    sha: input.sha,
    ref: input.ref,
    event: input.event,
    status: "queued",
    createdAt: input.now,
    createdBy: input.createdBy,
    jobCount: input.pipeline.jobs.length,
  };
  store.runs.put(run, 0);

  for (const job of input.pipeline.jobs) {
    store.jobs.put(
      {
        id: crypto.randomUUID(),
        version: 1,
        repo: input.repo,
        runId: run.id,
        runNumber: number,
        name: job.id,
        sha: input.sha,
        ref: input.ref,
        image: job.image,
        steps: job.steps,
        env: job.env,
        needs: job.needs,
        timeoutSeconds: job.timeoutSeconds,
        artifacts: job.artifacts,
        status: "queued",
        attempts: 0,
      },
      0,
    );
  }

  return run;
}

/** Jobs whose `needs` have all succeeded in the same run. */
function runnable(store: RepoStore, job: JobRecord): boolean {
  if (job.needs.length === 0) return true;
  const siblings = store.jobs.list().filter((candidate) => candidate.runId === job.runId);
  return job.needs.every(
    (need) => siblings.find((candidate) => candidate.name === need)?.status === "success",
  );
}

/**
 * Claims one job for a worker. A lease is a *promise to report back*: the worker renews it
 * while it works, and the reaper reclaims it otherwise.
 */
export function leaseJob(
  store: RepoStore,
  input: { runner: string; leasedBy: string; now: number; onlyRunId?: string },
): JobRecord | undefined {
  const candidates = store.jobs
    .list()
    .filter(
      (job) =>
        job.status === "queued" &&
        (!input.onlyRunId || job.runId === input.onlyRunId) &&
        runnable(store, job),
    )
    .sort((left, right) => left.runNumber - right.runNumber || left.name.localeCompare(right.name));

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
  store.jobs.put(leased, job.version);

  const run = store.runs.get(job.runId);
  if (run && run.status === "queued") {
    store.runs.put(
      { ...run, status: "running", startedAt: input.now, version: run.version + 1 },
      run.version,
    );
  }

  return leased;
}

export function heartbeat(store: RepoStore, jobId: string, leasedBy: string, now: number): boolean {
  const job = store.jobs.get(jobId);
  if (!job || job.status !== "running" || job.leasedBy !== leasedBy) return false;
  store.jobs.put(
    { ...job, leaseExpiresAt: now + LEASE_SECONDS, version: job.version + 1 },
    job.version,
  );
  return true;
}

/**
 * Records a result and rolls the run up. A run is `failure` as soon as one job fails —
 * there is nothing to wait for, and a green run with a red job would be a lie.
 */
export function completeJob(
  store: RepoStore,
  input: {
    jobId: string;
    leasedBy: string;
    conclusion: "success" | "failure" | "cancelled";
    exitCode?: number;
    error?: string;
    now: number;
  },
): JobRecord | undefined {
  const job = store.jobs.get(input.jobId);
  if (!job) return undefined;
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
  store.jobs.put(updated, job.version);
  rollUp(store, job.runId, input.now);
  return updated;
}

export function rollUp(store: RepoStore, runId: string, now: number): RunStatus {
  const run = store.runs.get(runId);
  if (!run) return "queued";

  const jobs = store.jobs.list().filter((job) => job.runId === runId);
  const failed = jobs.some((job) => job.status === "failure");
  const cancelled = jobs.some((job) => job.status === "cancelled");
  const done = jobs.every(
    (job) => job.status === "success" || job.status === "failure" || job.status === "cancelled",
  );

  const status: RunStatus = failed
    ? "failure"
    : cancelled
      ? "cancelled"
      : done
        ? "success"
        : jobs.some((job) => job.status === "running")
          ? "running"
          : "queued";

  if (status !== run.status) {
    store.runs.put(
      {
        ...run,
        status,
        startedAt: run.startedAt ?? (status === "running" ? now : undefined),
        ...(done ? { completedAt: now } : {}),
        version: run.version + 1,
      },
      run.version,
    );
  }
  return status;
}

/**
 * Returns expired leases to the queue. A job that has already been attempted the maximum
 * number of times is failed instead: a job that keeps killing its worker would otherwise
 * ping-pong forever.
 */
export function reapExpired(
  store: RepoStore,
  now: number,
): { requeued: number; failed: number } {
  let requeued = 0;
  let failed = 0;

  for (const job of store.jobs.list()) {
    if (job.status !== "running" || (job.leaseExpiresAt ?? 0) > now) continue;

    const giveUp = job.attempts >= MAX_ATTEMPTS;
    store.jobs.put(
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

    if (giveUp) failed++;
    else requeued++;
    rollUp(store, job.runId, now);
  }

  return { requeued, failed };
}

/**
 * Expires artifacts past the retention window: the bytes are removed and the record keeps
 * a date, so a download that 410s can say why instead of vanishing.
 */
export function pruneArtifacts(store: RepoStore, now: number, days = 30): number {
  const cutoff = now - days * 24 * 3600;
  let pruned = 0;

  for (const artifact of store.artifacts.list()) {
    if (artifact.expiredAt !== undefined || artifact.createdAt > cutoff) continue;
    try {
      rmSync(`${store.runDir(artifact.runId)}/artifacts/${artifact.file}`, { force: true });
    } catch {
      // A missing file is already the desired end state.
    }
    store.artifacts.put(
      { ...artifact, expiredAt: now, version: artifact.version + 1 },
      artifact.version,
    );
    pruned++;
  }
  return pruned;
}

/**
 * The check-run name a job reports under, so `gh pr checks` shows the jobs of a pipeline
 * rather than one opaque "CI" line.
 */
export function checkNameFor(run: RunRecord, jobName: string): string {
  return `${jobName}`.slice(0, 100);
}
