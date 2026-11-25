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
  ArtifactRecord,
  CheckConclusion,
  JobRecord,
  RepoStore,
  RunRecord,
  RunStatus,
  Store,
} from "../store/types";
import { rmSync } from "node:fs";

import { log } from "../lib/logger";
import { pruneReadNotifications } from "../policy/notifications";
import { artifactKey } from "../store/objects";
import type { Pipeline } from "./config";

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
function runnableSiblings(siblings: JobRecord[], job: JobRecord): boolean {
  if (job.needs.length === 0) return true;
  return job.needs.every(
    (need) => siblings.find((candidate) => candidate.name === need)?.status === "success",
  );
}

async function runnable(store: RepoStore, job: JobRecord): Promise<boolean> {
  return runnableSiblings(
    (await store.jobs.list()).filter((candidate) => candidate.runId === job.runId),
    job,
  );
}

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

export async function rollUp(store: RepoStore, runId: string, now: number): Promise<RunStatus> {
  const run = await store.runs.get(runId);
  if (!run) return "queued";

  // A cancelled run is final. Re-deriving its status from the jobs would let a worker's
  // late report — or the reaper — turn a cancel into a failure or a success, and the
  // cancel was a decision; this is the record of it.
  if (run.status === "cancelled") return "cancelled";

  const jobs = (await store.jobs.list()).filter((job) => job.runId === runId);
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
    await store.runs.put(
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

  // A job whose prerequisite failed can never be leased. Left `queued`, its check reads
  // `pending` forever, and `gh pr checks` reports work in flight for a run that is over.
  // Settled as cancelled — never started, not failed — so the rollup says what happened.
  if (status === "failure") {
    const blocked = new Set(
      jobs
        .filter((job) => job.status === "failure" || job.status === "cancelled")
        .map((job) => job.name),
    );
    const handled = new Set<string>();
    let settled = true;
    while (settled) {
      settled = false;
      for (const job of jobs) {
        if (handled.has(job.id) || job.status !== "queued") continue;
        if (!job.needs.some((need) => blocked.has(need))) continue;
        handled.add(job.id);
        const cancelled: JobRecord = {
          ...job,
          status: "cancelled",
          conclusion: "cancelled",
          completedAt: now,
          error: "A job this one needs did not succeed.",
          version: job.version + 1,
        };
        await store.jobs.put(cancelled, job.version);
        blocked.add(cancelled.name);
        settled = true;
        // The record says cancelled (it was withdrawn, not attempted); the check says
        // skipped, which is what `gh pr checks` knows how to show and count as not-run.
        await recordJobCheck(store, cancelled, { now, conclusion: "skipped" });
      }
    }
  }
  return status;
}

/**
 * The check run a finished job reports under (D38), shared by every path that settles a
 * job: a worker's own report, a cancel, and the reaper. One implementation because the
 * gate reads one name per job — a cancel that wrote a different shape would leave the
 * required check the run was gating on unanswered.
 */
export async function recordJobCheck(
  store: RepoStore,
  job: JobRecord,
  input: { now: number; publicUrl?: string; conclusion?: CheckConclusion },
): Promise<void> {
  const run = await store.runs.get(job.runId);
  if (!run) return;

  const existing = (await store.checkRuns.list()).find(
    (check) => check.headSha === run.sha && check.name === job.name,
  );
  const conclusion = input.conclusion ?? job.conclusion ?? job.status;
  await store.checkRuns.put(
    {
      id: existing?.id ?? crypto.randomUUID(),
      version: (existing?.version ?? 0) + 1,
      name: job.name.slice(0, 100),
      headSha: run.sha,
      status: "completed",
      conclusion:
        conclusion === "success"
          ? "success"
          : conclusion === "cancelled"
            ? "cancelled"
            : conclusion === "skipped"
              ? "skipped"
              : "failure",
      startedAt: job.startedAt ?? input.now,
      completedAt: job.completedAt ?? input.now,
      ...(input.publicUrl
        ? { detailsUrl: `${input.publicUrl}/${job.repo}/runs/${job.runNumber}` }
        : {}),
      runner: job.runner,
    },
    existing?.version ?? 0,
  );
}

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

/**
 * Expires artifacts past the retention window: the bytes are removed and the record keeps
 * a date, so a download that 410s can say why instead of vanishing.
 */
export async function pruneArtifacts(store: RepoStore, now: number, days = 30): Promise<number> {
  const cutoff = now - days * 24 * 3600;
  let pruned = 0;

  for (const artifact of await store.artifacts.list()) {
    if (artifact.expiredAt !== undefined || artifact.createdAt > cutoff) continue;
    try {
      // The bytes go first: a record that says "expired" while the object is still there
      // would never be revisited, and the bucket would keep growing in silence.
      await store.objects.delete(artifactKey(store.key, artifact.runId, artifact.file));
    } catch (error) {
      log.warn("could not remove artifact bytes; leaving the record for the next pass", {
        repo: store.key,
        artifact: artifact.file,
        ...(error instanceof Error ? { error: error.message } : {}),
      });
      continue;
    }
    await store.artifacts.put(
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

/**
 * How much history is kept, and why it is configurable at all.
 *
 * Every table here grows with history nobody reads — runs, jobs, artifacts and read
 * notifications. That growth is what would eventually force a database under D7 (the
 * trigger is 100k records in one table), so the writer prunes instead: retention turns
 * unbounded growth into a fixed window. The window is an operator's policy decision
 * ("we keep a quarter of green runs", "we keep everything but only for a week"), which is
 * why each value comes from the environment rather than from code.
 *
 * A value that is unset, unparseable or below its minimum falls back to the default: a
 * typo in a retention knob must never delete history.
 *
 * `keepRuns` and `runDays` are both floors, not alternatives — a run survives if it is
 * among the newest `keepRuns` **or** newer than `runDays`. Setting one to `0` disables
 * that floor (count-only or age-only retention); setting both to `0` prunes no runs at
 * all, because "delete every run as soon as it finishes" is always a mistake.
 */
export interface RetentionPolicy {
  /** Newest runs kept per repository, whatever their age. */
  keepRuns: number;
  /** Runs older than this many days may be pruned, however many there are. */
  runDays: number;
  /** Artifact bytes older than this many days are expired by the same pass. */
  artifactDays: number;
  /** Read notification threads older than this many days are dropped. */
  notificationDays: number;
  /** Seconds between passes. The timer itself lives in `src/index.ts` (D12). */
  intervalSeconds: number;
}

export const RETENTION_DEFAULTS: RetentionPolicy = {
  keepRuns: 100,
  runDays: 30,
  artifactDays: 30,
  notificationDays: 90,
  intervalSeconds: 3600,
};

function envCount(env: Record<string, string | undefined>, name: string, fallback: number): number {
  const raw = env[name]?.trim();
  if (raw === undefined || raw === "") return fallback;
  const value = Number(raw);
  return Number.isInteger(value) && value >= 0 ? value : fallback;
}

/**
 * Reads the retention policy from the environment, each knob with the reason it exists:
 *
 * - `KORREKT_RUN_RETENTION_COUNT` (100) — how much run history the runs page and
 *   `gh run view` are actually used for; beyond that nobody scrolls.
 * - `KORREKT_RUN_RETENTION_DAYS` (30) — how long a run's commit is still someone's
 *   business, so a quiet repository prunes by age and not only by count.
 * - `KORREKT_ARTIFACT_RETENTION_DAYS` (30) — artifact bytes are the largest thing on the
 *   data volume and previously expired only when a run happened to be created.
 * - `KORREKT_NOTIFICATION_RETENTION_DAYS` (90) — a read thread is an inbox entry nobody
 *   consults again; the inbox is the unread set, so the archive can be dropped.
 * - `KORREKT_RETENTION_INTERVAL` (3600) — how often the writer pays for a pass; the timer
 *   belongs to `src/index.ts`, because exactly one process may write (D12).
 */
export function retentionFromEnv(
  env: Record<string, string | undefined> = process.env,
): RetentionPolicy {
  return {
    keepRuns: envCount(env, "KORREKT_RUN_RETENTION_COUNT", RETENTION_DEFAULTS.keepRuns),
    runDays: envCount(env, "KORREKT_RUN_RETENTION_DAYS", RETENTION_DEFAULTS.runDays),
    artifactDays: envCount(env, "KORREKT_ARTIFACT_RETENTION_DAYS", RETENTION_DEFAULTS.artifactDays),
    notificationDays: envCount(
      env,
      "KORREKT_NOTIFICATION_RETENTION_DAYS",
      RETENTION_DEFAULTS.notificationDays,
    ),
    intervalSeconds: Math.max(
      1,
      envCount(env, "KORREKT_RETENTION_INTERVAL", RETENTION_DEFAULTS.intervalSeconds),
    ),
  };
}

function liveRun(status: RunStatus): boolean {
  return status === "queued" || status === "running";
}

export interface RunPruneCounts {
  runs: number;
  jobs: number;
  artifacts: number;
}

/**
 * Deletes finished runs past both retention floors, with everything that belongs to them.
 *
 * A run is deleted last: the record is what makes the pass idempotent, because the next
 * pass finds it again and retries the cleanup. `bucket.delete` is the only mutation (D7),
 * so a pruned record leaves a log line rather than a rewritten one.
 */
export async function pruneRuns(
  scope: RepoStore,
  now: number,
  policy: RetentionPolicy,
): Promise<RunPruneCounts> {
  const counts: RunPruneCounts = { runs: 0, jobs: 0, artifacts: 0 };
  if (policy.keepRuns <= 0 && policy.runDays <= 0) return counts;

  const cutoff = now - policy.runDays * 24 * 3600;
  const runs = await scope.runs.list();
  const kept = new Set(
    [...runs]
      .sort((left, right) => right.number - left.number)
      .slice(0, policy.keepRuns)
      .map((run) => run.id),
  );

  // Grouped once: a pass is O(records), not O(runs × records), because with a long
  // history the naive filter inside the loop is the expensive part of the pass.
  const jobsByRun = new Map<string, JobRecord[]>();
  for (const job of await scope.jobs.list()) {
    const bucket = jobsByRun.get(job.runId);
    if (bucket) bucket.push(job);
    else jobsByRun.set(job.runId, [job]);
  }
  const artifactsByRun = new Map<string, ArtifactRecord[]>();
  for (const artifact of await scope.artifacts.list()) {
    const bucket = artifactsByRun.get(artifact.runId);
    if (bucket) bucket.push(artifact);
    else artifactsByRun.set(artifact.runId, [artifact]);
  }

  for (const run of runs) {
    if (kept.has(run.id)) continue;
    if (liveRun(run.status)) continue;
    if (policy.runDays > 0 && run.createdAt >= cutoff) continue;

    const jobs = jobsByRun.get(run.id) ?? [];
    // The run's status is derived from its jobs, so this is belt and braces: a record
    // that lagged must never take a job a worker is still holding.
    if (jobs.some((job) => liveRun(job.status as RunStatus))) continue;

    for (const artifact of artifactsByRun.get(run.id) ?? []) {
      if (!(await scope.artifacts.has(artifact.id))) continue;
      await scope.objects
        .delete(artifactKey(scope.key, artifact.runId, artifact.file))
        .catch((error) => {
          // An orphaned object is a leak; a record without bytes breaks a download. The
          // record still goes, because this pass would otherwise never finish.
          log.warn("could not remove artifact bytes", {
            repo: scope.key,
            artifact: artifact.file,
            ...(error instanceof Error ? { error: error.message } : {}),
          });
        });
      await scope.artifacts.delete(artifact.id, artifact.version);
      counts.artifacts++;
    }

    for (const job of jobs) {
      if (!(await scope.jobs.has(job.id))) continue;
      await scope.jobs.delete(job.id, job.version);
      counts.jobs++;
    }

    // Log chunks are objects under the run's own key, and artifact bytes were removed
    // above; the prefix sweep takes whatever is left. The directory is the volume's copy
    // of a legacy single-file log, which a run deleted before the chunks may still hold.
    await scope.objects.deletePrefix(`${scope.key}/runs/${run.id}/`).catch((error) => {
      log.warn("could not remove the run's objects", {
        repo: scope.key,
        run: run.id,
        ...(error instanceof Error ? { error: error.message } : {}),
      });
    });
    rmSync(scope.runDir(run.id), { recursive: true, force: true });

    if (!(await scope.runs.has(run.id))) continue;
    await scope.runs.delete(run.id, run.version);
    counts.runs++;
  }

  return counts;
}

export interface RetentionReport {
  repositories: number;
  runs: number;
  jobs: number;
  artifacts: number;
  notifications: number;
}

/**
 * One retention pass over the whole deployment.
 *
 * Called from the writer's timer in `src/index.ts` (D12), never from a route: a pruner
 * that throws into a request path turns a housekeeping problem into a failed push. Every
 * failure is logged and the pass moves on, and one line per pass carries the counts, so
 * "why did the data volume stop growing" has an answer in the container log.
 */
export async function runRetention(
  store: Store,
  now: number,
  policy: RetentionPolicy = retentionFromEnv(),
): Promise<RetentionReport> {
  const report: RetentionReport = {
    repositories: 0,
    runs: 0,
    jobs: 0,
    artifacts: 0,
    notifications: 0,
  };

  try {
    for (const meta of await store.repositories.list()) {
      try {
        const scope = store.repo(meta.key);
        const pruned = await pruneRuns(scope, now, policy);
        report.repositories++;
        report.runs += pruned.runs;
        report.jobs += pruned.jobs;
        report.artifacts += pruned.artifacts;
        // Artifacts used to expire only when a run was created; the same window on the
        // same schedule keeps a quiet repository from holding its bytes forever.
        if (policy.artifactDays > 0) {
          report.artifacts += await pruneArtifacts(scope, now, policy.artifactDays);
        }
      } catch (error) {
        log.warn("retention failed for repository", { repo: meta.key, error });
      }
    }

    try {
      report.notifications = await pruneReadNotifications(
        store.notifications,
        now,
        policy.notificationDays,
      );
    } catch (error) {
      log.warn("notification retention failed", { error });
    }
  } catch (error) {
    log.warn("retention failed", { error });
  }

  log.info("retention pruned", {
    repositories: report.repositories,
    runs: report.runs,
    jobs: report.jobs,
    artifacts: report.artifacts,
    notifications: report.notifications,
    keepRuns: policy.keepRuns,
    runDays: policy.runDays,
    artifactDays: policy.artifactDays,
    notificationDays: policy.notificationDays,
  });

  return report;
}
