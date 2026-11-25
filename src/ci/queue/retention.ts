/**
 * How much history is kept. The writer prunes instead of letting every table grow with
 * history nobody reads, which is what would eventually force a database under D7.
 */

import { rmSync } from "node:fs";

import { log } from "../../lib/logger";
import { pruneReadNotifications } from "../../policy/notifications";
import type { ArtifactRecord, JobRecord, RepoStore, RunStatus, Store } from "../../store/types";
import { artifactKey } from "../../store/objects";
import { pruneArtifacts } from "./artifacts";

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
