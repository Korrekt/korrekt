/**
 * Creating a run and the queue's own deadlines (D39, D41).
 *
 * A run is created from a pipeline at a commit; each job sits in the queue until a worker
 * *leases* it (see `lease.ts`).
 */

import { log } from "../../lib/logger";
import type { JobRecord, RepoStore, RunRecord } from "../../store/types";
import type { Pipeline } from "../config";
import { pruneArtifacts } from "./artifacts";

export const LEASE_SECONDS = 120;
export const MAX_ATTEMPTS = 3;

/**
 * How long a job may sit in the queue before the forge fails it (D41).
 *
 * A lease already covers the worker that died; this covers the worker that never arrived.
 * Without it a queue with nobody polling ages in no way at all — nothing else writes to a
 * `queued` job — and the check a required status waits on stays pending for as long as the
 * forge runs, which means the pull request can never merge and never says why.
 *
 * An hour, because a deployment, a scale-to-zero window and a slow image pull all fit
 * inside it, and because a wrong "no worker took this" is worse than a late one.
 */
export const QUEUE_DEADLINE_SECONDS = 3600;

export async function createRun(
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
): Promise<RunRecord> {
  // Runs are the natural heartbeat of a repository, so this is where old artifacts go.
  // Best effort: a pruner must never fail the run it is doing housekeeping for, and the
  // scheduled pass in `runRetention` picks up whatever this one could not finish.
  try {
    await pruneArtifacts(store, input.now);
  } catch (error) {
    log.warn("artifact retention failed", { repo: store.key, error });
  }

  const number = await store.allocate("run");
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
  await store.runs.put(run, 0);

  // A queued job is already a check that has not reported. GitHub's check suite exists
  // from the moment the workflow is queued, and `gh pr checks` shows "pending" rather than
  // "no checks reported" while it waits; without this record a queued run was invisible to
  // every client until a worker finished, which is the state only a successful run left.
  const checks = await store.checkRuns.list();

  for (const job of input.pipeline.jobs) {
    await store.jobs.put(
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

    // A re-run of the same job on the same commit takes the existing record back to
    // queued: its old conclusion describes a run that has been superseded, and leaving it
    // would let `gh pr checks` report a pass for work the new run has not done yet.
    const existing = checks.find(
      (check) => check.headSha === input.sha && check.name === job.id.slice(0, 100),
    );
    await store.checkRuns.put(
      {
        id: existing?.id ?? crypto.randomUUID(),
        version: (existing?.version ?? 0) + 1,
        name: job.id.slice(0, 100),
        headSha: input.sha,
        status: "queued",
      },
      existing?.version ?? 0,
    );
  }

  return run;
}

/** Jobs whose `needs` have all succeeded in the same run. */
export function runnableSiblings(siblings: JobRecord[], job: JobRecord): boolean {
  if (job.needs.length === 0) return true;
  return job.needs.every(
    (need) => siblings.find((candidate) => candidate.name === need)?.status === "success",
  );
}

export async function runnable(store: RepoStore, job: JobRecord): Promise<boolean> {
  return runnableSiblings(
    (await store.jobs.list()).filter((candidate) => candidate.runId === job.runId),
    job,
  );
}
