import { iso, type ApiContext, type ApiDeps } from "../helpers";
import { apiUrl } from "../helpers";
import { capabilityProtocolPath, runnerScopeOf } from "../../../auth/runner";
import { pullCoordinatesOf } from "../../../ci/trigger";
import type { JobRecord as Job, RunRecord as Run } from "../../../store/types";

export async function readJson(c: ApiContext): Promise<Record<string, any> | undefined> {
  try {
    const value = (await c.req.json()) as unknown;
    return typeof value === "object" && value !== null ? (value as Record<string, any>) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * A job capability may act for the one job it names and no other (0046).
 *
 * The path helper already keeps it inside the runner protocol; this is the second half:
 * between two jobs of the same repository the only difference is the id in the path, and a
 * leaked capability must not be able to report or overwrite its neighbour's result. 404,
 * not 403, so a job id is not an oracle.
 */
export function capabilityJobRefusal(c: ApiContext, jobId: string): Response | undefined {
  const scope = runnerScopeOf(c.get("claims"));
  if (scope.kind !== "runner" || !scope.capability) return undefined;
  const allowedPath = capabilityProtocolPath(
    c.req.method,
    c.req.path,
    scope.repo,
    scope.capability.job,
  );
  if (!allowedPath || scope.capability.job !== jobId) {
    return c.json({ message: "Not Found" }, 404);
  }
  return undefined;
}

export function runJson(deps: ApiDeps, run: Run): Record<string, unknown> {
  // A pull request run names both ends of the comparison it tested, so a reviewer can see
  // what it was checked against without opening the pull request (D38).
  const pull = pullCoordinatesOf(run);
  return {
    id: run.id,
    number: run.number,
    sha: run.sha,
    ref: run.ref,
    event: run.event,
    status: run.status,
    created_at: iso(run.createdAt),
    started_at: run.startedAt ? iso(run.startedAt) : null,
    completed_at: run.completedAt ? iso(run.completedAt) : null,
    created_by: run.createdBy,
    job_count: run.jobCount,
    ...(pull ? { pull_number: pull.number, base_ref: pull.baseRef, base_sha: pull.baseSha } : {}),
    html_url: `${deps.publicUrl}/${run.repo}/runs/${run.number}`,
  };
}

/** GitHub's run status is two fields: a coarse state and a conclusion. */
export function ghStatus(run: Run): { status: string; conclusion: string | null } {
  if (run.status === "queued") return { status: "queued", conclusion: null };
  if (run.status === "running") return { status: "in_progress", conclusion: null };
  return { status: "completed", conclusion: run.status };
}

/**
 * The Actions API that `gh run` reads. It mirrors GitHub's field names because `gh` maps
 * them, and `workflow_id` is stable per repository: there is one pipeline file, so one
 * workflow.
 */
export function workflowRunJson(deps: ApiDeps, run: Run): Record<string, unknown> {
  const { status, conclusion } = ghStatus(run);
  const base = apiUrl(deps, `/repos/${run.repo}/actions/runs/${run.number}`);
  return {
    // `gh` decodes these as integers, so the id is the run number — unique per
    // repository, which is all a URL needs — rather than the store's UUID.
    id: run.number,
    node_id: run.id,
    name: "CI",
    display_title: `${run.ref.replace("refs/heads/", "")} · ${run.sha.slice(0, 7)}`,
    path: ".korrekt/ci.yml",
    event: run.event,
    workflow_id: 1,
    run_number: run.number,
    run_attempt: 1,
    head_branch: run.ref.replace("refs/heads/", ""),
    head_sha: run.sha,
    status,
    conclusion,
    created_at: iso(run.createdAt),
    updated_at: iso(run.completedAt ?? run.startedAt ?? run.createdAt),
    run_started_at: run.startedAt ? iso(run.startedAt) : null,
    completed_at: run.completedAt ? iso(run.completedAt) : null,
    html_url: `${deps.publicUrl}/${run.repo}/runs/${run.number}`,
    jobs_url: `${base}/jobs`,
    logs_url: `${base}/logs`,
    check_suite_url: `${deps.publicUrl}/${run.repo}/runs/${run.number}`,
    head_commit: {
      id: run.sha,
      message: "",
      author: { name: run.createdBy, email: "" },
    },
    repository: {
      id: 0,
      name: run.repo.split("/")[1],
      full_name: run.repo,
      owner: { login: run.repo.split("/")[0] },
    },
    head_repository: {
      id: 0,
      name: run.repo.split("/")[1],
      full_name: run.repo,
      owner: { login: run.repo.split("/")[0] },
    },
  };
}

export function workflowJobJson(deps: ApiDeps, job: Job, index: number): Record<string, unknown> {
  const done = job.status === "success" || job.status === "failure" || job.status === "cancelled";
  return {
    id: job.runNumber * 100 + index,
    node_id: job.id,
    run_id: job.runNumber,
    run_attempt: 1,
    name: job.name,
    status: done ? "completed" : job.status === "running" ? "in_progress" : "queued",
    conclusion: done ? job.status : null,
    started_at: job.startedAt ? iso(job.startedAt) : null,
    completed_at: job.completedAt ? iso(job.completedAt) : null,
    html_url: `${deps.publicUrl}/${job.repo}/runs/${job.runNumber}`,
    labels: [job.image],
    runner_name: job.runner ?? null,
    steps: job.steps.map((step, index) => ({
      name: step.name ?? `Run ${step.run.slice(0, 40)}`,
      number: index + 1,
      status: done ? "completed" : job.status === "running" ? "in_progress" : "queued",
      conclusion: done ? job.status : null,
    })),
  };
}

export function jobJson(deps: ApiDeps, job: Job, includeSteps: boolean): Record<string, unknown> {
  return {
    id: job.id,
    run_number: job.runNumber,
    name: job.name,
    status: job.status,
    conclusion: job.conclusion ?? null,
    attempts: job.attempts,
    runner: job.runner ?? null,
    exit_code: job.exitCode ?? null,
    error: job.error ?? null,
    started_at: job.startedAt ? iso(job.startedAt) : null,
    completed_at: job.completedAt ? iso(job.completedAt) : null,
    ...(includeSteps
      ? {
          image: job.image,
          steps: job.steps,
          env: job.env,
          needs: job.needs,
          timeout_seconds: job.timeoutSeconds,
          artifacts: job.artifacts,
          sha: job.sha,
          ref: job.ref,
        }
      : {}),
    url: `${deps.publicUrl}/${job.repo}/runs/${job.runNumber}`,
  };
}

/** The job a `runner/jobs/:id/...` route is about, when it is leased and still running. */
export async function running(
  c: ApiContext,
  deps: ApiDeps,
): Promise<{ store: ReturnType<ApiDeps["store"]["repo"]>; job: Job } | Response> {
  const jobId = c.req.param("id") ?? "";
  const store = deps.store.repo(`${c.req.param("owner")}/${c.req.param("repo")}`);
  const job = await store.jobs.get(jobId);
  if (!job) return c.json({ message: "Not Found" }, 404);
  if (job.status !== "running") return c.json({ message: "This job is not leased." }, 409);
  return { store, job };
}

/** One pipeline file, one workflow. `gh run list` resolves workflow ids to names. */
const WORKFLOW = { id: 1, name: "CI", path: ".korrekt/ci.yml" };

/**
 * `gh workflow run` accepts an id, a file name or a workflow name, and the file name is
 * the base name — `ci.yml`, not `.korrekt/ci.yml` — because the API path segment cannot
 * carry a slash. All four forms name the one pipeline.
 */
export function isThisWorkflow(wanted: string): boolean {
  return (
    wanted === String(WORKFLOW.id) ||
    wanted === WORKFLOW.name ||
    wanted === WORKFLOW.path ||
    wanted === WORKFLOW.path.split("/").pop()
  );
}

export function workflowJson(deps: ApiDeps, key: string): Record<string, unknown> {
  return {
    ...WORKFLOW,
    node_id: `${key}/ci`,
    state: "active",
    created_at: iso(deps.now()),
    updated_at: iso(deps.now()),
    url: apiUrl(deps, `/repos/${key}/actions/workflows/1`),
    html_url: `${deps.publicUrl}/${key}/runs`,
    badge_url: `${deps.publicUrl}/${key}/runs`,
  };
}

/** `gh` accepts either a run's uuid or its number, so every lookup does too. */
export async function runFromParam(
  store: ReturnType<ApiDeps["store"]["repo"]>,
  wanted: string,
): Promise<Run | undefined> {
  return (await store.runs.list()).find(
    (candidate) => candidate.id === wanted || String(candidate.number) === wanted,
  );
}
