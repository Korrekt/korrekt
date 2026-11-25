/** Checks, pipeline runs, their jobs and artifacts, and commit statuses (D38, D39, D41). */

import type { Versioned } from "./core";

export type CheckStatus = "queued" | "in_progress" | "completed";
export type CheckConclusion =
  "success" | "failure" | "neutral" | "cancelled" | "timed_out" | "action_required" | "skipped";

/** One check run a runner reported for a commit (D38). */
export interface CheckRunRecord extends Versioned {
  name: string;
  headSha: string;
  status: CheckStatus;
  conclusion?: CheckConclusion;
  externalId?: string;
  detailsUrl?: string;
  startedAt?: number;
  completedAt?: number;
  output?: { title?: string; summary?: string };
  /** The runner token's subject, for "who reported this". */
  runner?: string;
}

export type RunStatus = "queued" | "running" | "success" | "failure" | "cancelled";

/** One pipeline run for a commit (D39). */
export interface RunRecord extends Versioned {
  repo: string;
  /** Short, human-quotable number, per repository. */
  number: number;
  sha: string;
  ref: string;
  event: "push" | "pull_request" | "workflow_dispatch";
  status: RunStatus;
  createdAt: number;
  startedAt?: number;
  completedAt?: number;
  createdBy: string;
  jobCount: number;
  /**
   * Both ends of the comparison a `pull_request` run tested. Recorded so a reviewer can see
   * what was built against what, and so `gh run view` need not guess the base from the run's
   * ref — the head branch alone says nothing about the target.
   */
  pull?: { number: number; baseRef: string; baseSha: string };
}

export type JobStatus = "queued" | "running" | "success" | "failure" | "cancelled";

/**
 * One job of a run, and the lease that makes a worker disposable (D41): a worker claims a
 * job for a while, renews it, and if it dies the reaper hands the job back.
 */
export interface JobRecord extends Versioned {
  repo: string;
  runId: string;
  runNumber: number;
  name: string;
  sha: string;
  ref: string;
  image: string;
  steps: Array<{ run: string; name?: string }>;
  env: Record<string, string>;
  needs: string[];
  timeoutSeconds: number;
  artifacts: string[];
  status: JobStatus;
  attempts: number;
  /** Set while a worker holds the job. */
  leaseExpiresAt?: number;
  /** The worker's chosen name, for display and logs. */
  runner?: string;
  /**
   * The account that holds the lease. Ownership is checked against this rather than
   * `runner`, because a worker names itself and could otherwise claim another's job.
   */
  leasedBy?: string;
  startedAt?: number;
  completedAt?: number;
  conclusion?: "success" | "failure" | "cancelled";
  exitCode?: number;
  error?: string;
  /**
   * The pre-chunk single log file, on the volume. Read only when `logChunks` is absent, so
   * a job that ran before logs were objects keeps its text.
   */
  logFile?: string;
  /** How many chunk objects this job's log has; absent means the legacy single file. */
  logChunks?: number;
  /** Bytes of log stored, so the cap is one addition rather than a listing. */
  logBytes?: number;
}

/** A zip a job produced (D39's artifacts key). */
export interface ArtifactRecord extends Versioned {
  repo: string;
  runId: string;
  runNumber: number;
  jobId: string;
  jobName: string;
  name: string;
  sizeBytes: number;
  /** File name inside the run's artifact directory. */
  file: string;
  createdAt: number;
  /** Set when the retention window passed; the bytes are gone, the record says why. */
  expiredAt?: number;
}

/** One commit status, the older and simpler sibling of a check run (D38). */
export interface StatusRecord extends Versioned {
  sha: string;
  state: "error" | "failure" | "pending" | "success";
  context: string;
  description?: string;
  targetUrl?: string;
  creator: string;
  createdAt: number;
}
