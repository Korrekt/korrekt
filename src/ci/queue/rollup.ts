/**
 * Turning job outcomes into the run's status and into the check runs `gh pr checks` reads
 * (D38, D41). A run is `failure` as soon as one job fails — there is nothing to wait for.
 */

import type {
  CheckConclusion,
  JobRecord,
  RepoStore,
  RunRecord,
  RunStatus,
} from "../../store/types";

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

/**
 * The check-run name a job reports under, so `gh pr checks` shows the jobs of a pipeline
 * rather than one opaque "CI" line.
 */
export function checkNameFor(run: RunRecord, jobName: string): string {
  return `${jobName}`.slice(0, 100);
}
