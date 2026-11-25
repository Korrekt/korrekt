import type { Hono } from "hono";

import {
  accessOf,
  apiError,
  apiUrl,
  auditRequest,
  canWrite,
  iso,
  loadRepo,
  sendJson,
  unprocessable,
  type ApiContext,
  type ApiDeps,
  type ApiEnv,
  type LoadedRepo,
} from "./helpers";
import { loadPipelineAt } from "../../ci/source";
import {
  RUNNER_TOKEN_LIFETIME_SECONDS,
  capabilityProtocolPath,
  mintRunnerToken,
  runnerScopeOf,
} from "../../auth/runner";
import {
  CAPABILITY_LIFETIME_SECONDS,
  CAPABILITY_MAX_LIFETIME_SECONDS,
  mintCapability,
} from "../../ci/capability";
import { isProtectedRef } from "../../ci/policy";
import { pullCoordinatesOf } from "../../ci/trigger";
import { createZip } from "../../ci/zip";
import {
  cancelRun,
  completeJob,
  createRun,
  heartbeat,
  leaseJob,
  reapExpired,
  recordJobCheck,
  LEASE_SECONDS,
} from "../../ci/queue";
import { MAX_LOG_BYTES, readJobLog } from "../../ci/logs";
import { ConflictError } from "../../store/jsonl";
import { artifactKey, logChunkKey } from "../../store/objects";
import type { ArtifactRecord, JobRecord as Job, RunRecord as Run } from "../../store/types";
import { log } from "../../lib/logger";

async function readJson(c: ApiContext): Promise<Record<string, any> | undefined> {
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
function capabilityJobRefusal(c: ApiContext, jobId: string): Response | undefined {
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

function runJson(deps: ApiDeps, run: Run): Record<string, unknown> {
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
function ghStatus(run: Run): { status: string; conclusion: string | null } {
  if (run.status === "queued") return { status: "queued", conclusion: null };
  if (run.status === "running") return { status: "in_progress", conclusion: null };
  return { status: "completed", conclusion: run.status };
}

/**
 * The Actions API that `gh run` reads. It mirrors GitHub's field names because `gh` maps
 * them, and `workflow_id` is stable per repository: there is one pipeline file, so one
 * workflow.
 */
function workflowRunJson(deps: ApiDeps, run: Run): Record<string, unknown> {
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

function workflowJobJson(deps: ApiDeps, job: Job, index: number): Record<string, unknown> {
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

function jobJson(deps: ApiDeps, job: Job, includeSteps: boolean): Record<string, unknown> {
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

export function registerRunRoutes(api: Hono<ApiEnv>, deps: ApiDeps): void {
  const repoStore = (key: string) => deps.store.repo(key);

  /**
   * Queues a run of the pipeline committed at `ref`. `.korrekt/ci.yml` is read from that
   * commit, so a run always describes the pipeline that arrived with the code it tests.
   * Both entry points — the API's manual run and `gh workflow run` — land here.
   */
  async function queueRun(
    c: ApiContext,
    loaded: LoadedRepo,
    ref: string,
    event: "push" | "pull_request" | "workflow_dispatch",
  ): Promise<Response> {
    const refs = await deps.enroute.listRefs(loaded.key);
    const sha =
      refs.refs.find((candidate) => candidate.name === ref)?.objectId ??
      (ref === loaded.meta.defaultBranch || ref === `refs/heads/${loaded.meta.defaultBranch}`
        ? refs.refs.find((candidate) => candidate.name === refs.defaultBranch)?.objectId
        : undefined);
    if (!sha) return unprocessable(c, `No ref ${ref} in this repository.`);

    const found = await loadPipelineAt(deps, loaded.key, sha);
    if (found.kind === "unreadable") {
      return apiError(c, 500, "The pipeline could not be read from the repository.");
    }
    if (found.kind === "missing") {
      return unprocessable(
        c,
        "This commit has no .korrekt/ci.yml, so there is no pipeline to run.",
      );
    }
    if (found.kind === "invalid") {
      return c.json({ message: "The pipeline is not valid.", errors: found.errors }, 422);
    }

    const run = await createRun(repoStore(loaded.key), {
      repo: loaded.key,
      sha,
      ref,
      event,
      pipeline: found.pipeline,
      createdBy: loaded.claims.login,
      now: deps.now(),
    });

    await auditRequest(c, deps, {
      action: "run.create",
      claims: loaded.claims,
      scope: loaded.key,
      target: `${loaded.key}#${run.number}`,
      detail: { sha, jobs: run.jobCount, event },
    });
    return sendJson(c, runJson(deps, run), 201);
  }

  api.post("/repos/:owner/:repo/runs", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;

    const body = (await readJson(c)) ?? {};
    const ref =
      typeof body.ref === "string" && body.ref
        ? body.ref
        : `refs/heads/${loaded.meta.defaultBranch}`;
    const event =
      body.event === "pull_request" || body.event === "workflow_dispatch" ? body.event : "push";
    return queueRun(c, loaded, ref, event);
  });

  api.get("/repos/:owner/:repo/runs", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;

    const runs = (await repoStore(loaded.key).runs.list())
      .sort((left, right) => right.number - left.number)
      .slice(0, 50);
    return sendJson(c, {
      total_count: runs.length,
      runs: runs.map((run) => runJson(deps, run)),
    });
  });

  api.get("/repos/:owner/:repo/runs/:number", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;

    const number = Number(c.req.param("number"));
    const store = repoStore(loaded.key);
    const run = (await store.runs.list()).find((candidate) => candidate.number === number);
    if (!run) return c.json({ message: "Not Found" }, 404);

    const jobs = (await store.jobs.list())
      .filter((job) => job.runId === run.id)
      .sort((left, right) => left.name.localeCompare(right.name));

    return sendJson(c, {
      ...runJson(deps, run),
      jobs: jobs.map((job) => jobJson(deps, job, true)),
    });
  });

  // ── the Actions API, as `gh run` reads it ────────────────────────────────

  api.get("/repos/:owner/:repo/actions/runs", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;

    const perPage = Math.min(Number(c.req.query("per_page") ?? "30") || 30, 100);
    const runs = (await repoStore(loaded.key).runs.list()).sort(
      (left, right) => right.number - left.number,
    );
    return sendJson(c, {
      total_count: runs.length,
      workflow_runs: runs.slice(0, perPage).map((run) => workflowRunJson(deps, run)),
    });
  });

  /** `gh run view <number|id>` accepts either, so this does too. */
  /**
   * One pipeline file, one workflow. `gh run list` resolves workflow ids to names, so this
   * shape is required even though the answer never varies.
   */
  const WORKFLOW = { id: 1, name: "CI", path: ".korrekt/ci.yml" };

  /**
   * `gh workflow run` accepts an id, a file name or a workflow name, and the file name is
   * the base name — `ci.yml`, not `.korrekt/ci.yml` — because the API path segment cannot
   * carry a slash. All four forms name the one pipeline.
   */
  const isThisWorkflow = (wanted: string): boolean =>
    wanted === String(WORKFLOW.id) ||
    wanted === WORKFLOW.name ||
    wanted === WORKFLOW.path ||
    wanted === WORKFLOW.path.split("/").pop();
  const workflowJson = (deps: ApiDeps, key: string) => ({
    ...WORKFLOW,
    node_id: `${key}/ci`,
    state: "active",
    created_at: iso(deps.now()),
    updated_at: iso(deps.now()),
    url: apiUrl(deps, `/repos/${key}/actions/workflows/1`),
    html_url: `${deps.publicUrl}/${key}/runs`,
    badge_url: `${deps.publicUrl}/${key}/runs`,
  });

  api.get("/repos/:owner/:repo/actions/workflows", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;
    return sendJson(c, {
      total_count: 1,
      workflows: [workflowJson(deps, loaded.key)],
    });
  });

  api.get("/repos/:owner/:repo/actions/workflows/:id", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;
    const wanted = c.req.param("id") ?? "";
    if (!isThisWorkflow(wanted)) return c.json({ message: "Not Found" }, 404);
    return sendJson(c, workflowJson(deps, loaded.key));
  });

  api.get("/repos/:owner/:repo/actions/runs/:id", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;

    const wanted = c.req.param("id") ?? "";
    const store = repoStore(loaded.key);
    const run = (await store.runs.list()).find(
      (candidate) => candidate.id === wanted || String(candidate.number) === wanted,
    );
    if (!run) return c.json({ message: "Not Found" }, 404);
    return sendJson(c, workflowRunJson(deps, run));
  });

  api.get("/repos/:owner/:repo/actions/runs/:id/jobs", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;

    const wanted = c.req.param("id") ?? "";
    const store = repoStore(loaded.key);
    const run = (await store.runs.list()).find(
      (candidate) => candidate.id === wanted || String(candidate.number) === wanted,
    );
    if (!run) return c.json({ message: "Not Found" }, 404);

    const jobs = (await store.jobs.list()).filter((job) => job.runId === run.id);
    return sendJson(c, {
      total_count: jobs.length,
      jobs: jobs.map((job, index) => workflowJobJson(deps, job, index)),
    });
  });

  /** `gh run view --job=<id>`: the numeric id is the one the jobs list handed out. */
  api.get("/repos/:owner/:repo/actions/jobs/:id", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;

    const wanted = Number(c.req.param("id"));
    const store = repoStore(loaded.key);
    const run = (await store.runs.list()).find(
      (candidate) => candidate.number === Math.floor(wanted / 100),
    );
    if (!run) return c.json({ message: "Not Found" }, 404);

    // The id in the jobs list is the run number and the job's position in that run, so the
    // reverse lookup has to count the same way.
    const jobs = (await store.jobs.list()).filter((candidate) => candidate.runId === run.id);
    const index = wanted % 100;
    const job = jobs[index];
    if (!job) return c.json({ message: "Not Found" }, 404);
    return sendJson(c, { ...workflowJobJson(deps, job, index), run_id: run.number });
  });

  /**
   * `gh run view --log` reads a zip of one text file per job. GitHub redirects to object
   * storage here; answering with the bytes directly is the same thing without the hop.
   */
  api.get("/repos/:owner/:repo/actions/runs/:id/logs", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;

    const wanted = c.req.param("id") ?? "";
    const store = repoStore(loaded.key);
    const run = (await store.runs.list()).find(
      (candidate) => candidate.id === wanted || String(candidate.number) === wanted,
    );
    if (!run) return c.json({ message: "Not Found" }, 404);

    const entries: Array<{ name: string; data: Uint8Array }> = [];
    const encoder = new TextEncoder();
    for (const job of (await store.jobs.list()).filter((candidate) => candidate.runId === run.id)) {
      const body = await readJobLog(store, job);

      // `gh run view --log` looks for `<job>/<step number>_<step name>.txt`, one file per
      // step, so the job's log is split on the `$ <command>` headers the worker writes.
      // The worker's own `$ checkout …` section is not a pipeline step, so it joins the
      // preamble and lands in the first step's file.
      const preamble: string[] = [];
      const sections: string[][] = [];
      let firstHeader: string | undefined;
      for (const line of body.split("\n")) {
        // The header itself is the step name, which the file name already carries.
        if (line.startsWith("$ ")) {
          firstHeader ??= line.slice(2);
          sections.push([]);
        } else if (sections.length === 0) preamble.push(line);
        else sections[sections.length - 1]!.push(line);
      }
      const checkout = firstHeader?.startsWith("checkout ") ? sections.shift() : undefined;
      // The checkout line is worth keeping (it names the commit), so it survives as text.
      const head = checkout ? [...preamble, `$ ${firstHeader}`, ...checkout] : preamble;

      const steps = job.steps.length > 0 ? job.steps : [{ run: "run" }];
      const name = `${job.name.replace(/\//g, "")}`;

      steps.forEach((step, index) => {
        const lines = sections[index] ?? [];
        const content = index === 0 ? [...head, ...lines] : lines;
        const label = (step.name ?? step.run).slice(0, 80).replace(/[\n\r]/g, " ");
        entries.push({
          name: `${name}/${index + 1}_${label}.txt`,
          data: encoder.encode(content.join("\n")),
        });
      });
    }

    const zip = createZip(entries, new Date(deps.now() * 1000));
    return c.body(zip.buffer as ArrayBuffer, 200, {
      "content-type": "application/zip",
      "content-disposition": `attachment; filename="${loaded.key.replace("/", "-")}-${run.number}.zip"`,
    });
  });

  /**
   * `gh workflow run`: a run of the pipeline at a ref, started by a person rather than by a
   * push. The ref is resolved to its commit first, because a run names a commit and the
   * pipeline that commit carries — not whatever `main` says by the time a worker leases it.
   */
  api.post("/repos/:owner/:repo/actions/workflows/:id/dispatches", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;

    const wanted = c.req.param("id") ?? "";
    if (!isThisWorkflow(wanted)) return c.json({ message: "Not Found" }, 404);

    const body = (await readJson(c)) ?? {};
    const branch = typeof body.ref === "string" && body.ref ? body.ref : loaded.meta.defaultBranch;
    // GitHub answers 204 with no body; an id is additive, and `gh` ignores what it does
    // not need, so the created run is named here rather than left for a second request.
    return queueRun(c, loaded, `refs/heads/${branch}`, "workflow_dispatch");
  });

  /**
   * `gh run rerun` on an existing run: a new run of the same commit and pipeline, which is
   * what a rerun is. The old run stays as it was — history is not rewritten.
   */
  api.post("/repos/:owner/:repo/actions/runs/:id/rerun", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;

    const wanted = c.req.param("id") ?? "";
    const store = repoStore(loaded.key);
    const previous = (await store.runs.list()).find(
      (candidate) => candidate.id === wanted || String(candidate.number) === wanted,
    );
    if (!previous) return c.json({ message: "Not Found" }, 404);

    const found = await loadPipelineAt(deps, loaded.key, previous.sha);
    if (found.kind !== "parsed") {
      return unprocessable(c, "The pipeline at this commit can no longer be read.");
    }

    const run = await createRun(store, {
      repo: loaded.key,
      sha: previous.sha,
      ref: previous.ref,
      event: "workflow_dispatch",
      pipeline: found.pipeline,
      createdBy: loaded.claims.login,
      now: deps.now(),
    });
    await auditRequest(c, deps, {
      action: "run.create",
      claims: loaded.claims,
      scope: loaded.key,
      target: `${loaded.key}#${run.number}`,
      detail: { sha: run.sha, rerun_of: previous.number },
    });
    // `gh` parses the body even though GitHub sends an empty one.
    return sendJson(c, { id: run.number, run_number: run.number, status: "queued" }, 201);
  });

  /**
   * `gh run cancel`, and the run page's Cancel button.
   *
   * A run that cannot finish pins the check a merge waits on, so stopping one has to be
   * possible from outside — and a queued run must stop at once, because nothing holds it.
   * A running job's container carries on (Korrekt does not execute build code, D38); what
   * settles here is the record, and the worker's late report is answered with the
   * cancelled job rather than resurrecting the run.
   */
  api.post("/repos/:owner/:repo/actions/runs/:id/cancel", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;

    // A browser's Cancel button is a form, and a form cannot read JSON: it is sent back to
    // the page it came from, which then shows whatever the record says. `gh` and the web
    // tier send JSON (or no body) and read the run below.
    const fromForm = (c.req.header("content-type") ?? "").startsWith(
      "application/x-www-form-urlencoded",
    );
    const backTo = (number: number) =>
      c.redirect(`${deps.publicUrl}/${loaded.key}/runs/${number}`, 303);

    const store = repoStore(loaded.key);
    const run = await runFromParam(store, c.req.param("id") ?? "");
    if (!run) return c.json({ message: "Not Found" }, 404);

    const outcome = await cancelRun(store, {
      runId: run.id,
      now: deps.now(),
      publicUrl: deps.publicUrl,
    });
    if (outcome.kind === "missing") return c.json({ message: "Not Found" }, 404);
    if (outcome.kind === "finished") {
      // 409, not 500: the request was understood and the run is simply past cancelling.
      if (fromForm) return backTo(run.number);
      return apiError(c, 409, "This run has already finished; there is nothing to cancel.");
    }

    // "Who stopped this pipeline" is an operational question, so it is in the log beside
    // the run's creation; a losing race to cancel a finished run writes nothing.
    await auditRequest(c, deps, {
      action: "run.cancel",
      claims: loaded.claims,
      scope: loaded.key,
      target: `${loaded.key}#${outcome.run.number}`,
      detail: { was: run.status },
    });

    if (fromForm) return backTo(outcome.run.number);
    return sendJson(c, workflowRunJson(deps, outcome.run), 202);
  });

  // ── artifacts (D39's `artifacts:` key) ───────────────────────────────────

  const MAX_ARTIFACT_BYTES = 100 * 1024 * 1024;
  const MAX_ARTIFACTS_PER_JOB = 20;
  /** How long a build's output is kept. GitHub's free default is 90 days; 30 is honest. */
  const ARTIFACT_RETENTION_DAYS = Number(process.env.KORREKT_ARTIFACT_RETENTION_DAYS ?? "30") || 30;

  /** `gh` decodes ids as integers, so the public id is derived from the stored uuid. */
  const publicArtifactId = (artifact: ArtifactRecord): number =>
    Number.parseInt(
      new Bun.CryptoHasher("sha256").update(artifact.id).digest("hex").slice(0, 8),
      16,
    ) % 2_000_000_000;

  const artifactJson = (deps: ApiDeps, key: string, artifact: ArtifactRecord) => {
    // The URLs must carry the public id, or `gh run download` asks for an id no route has.
    const base = apiUrl(deps, `/repos/${key}/actions/artifacts/${publicArtifactId(artifact)}`);
    return {
      id: publicArtifactId(artifact),
      node_id: artifact.id,
      name: artifact.name,
      size_in_bytes: artifact.sizeBytes,
      expired: artifact.expiredAt !== undefined,
      created_at: iso(artifact.createdAt),
      expires_at: iso(artifact.createdAt + ARTIFACT_RETENTION_DAYS * 24 * 3600),
      updated_at: iso(artifact.createdAt),
      archive_download_url: `${base}/zip`,
      url: base,
      // Korrekt extension: which job produced it.
      job: artifact.jobName,
    };
  };

  const findArtifact = async (
    store: ReturnType<typeof repoStore>,
    wanted: string,
  ): Promise<ArtifactRecord | undefined> => {
    const id = Number(wanted);
    return (await store.artifacts.list()).find((candidate) => publicArtifactId(candidate) === id);
  };

  const runFromParam = async (
    store: ReturnType<typeof repoStore>,
    wanted: string,
  ): Promise<Run | undefined> =>
    (await store.runs.list()).find(
      (candidate) => candidate.id === wanted || String(candidate.number) === wanted,
    );

  /** The worker uploads one zip per declared artifact: raw bytes, name in the query. */
  api.post("/repos/:owner/:repo/runner/jobs/:id/artifacts", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;
    const denied = capabilityJobRefusal(c, c.req.param("id") ?? "");
    if (denied) return denied;
    const found = await running(c);
    if (found instanceof Response) return found;

    const name = (c.req.query("name") ?? "").trim().slice(0, 100);
    if (!name) return unprocessable(c, "An artifact needs a name.");
    // Only what the pipeline declared: an artifact nobody asked for is a surprise bill.
    if (!found.job.artifacts.includes(name)) {
      return unprocessable(c, `This job does not declare an artifact named ${name}.`);
    }

    const already = (await found.store.artifacts.list()).filter(
      (artifact) => artifact.jobId === found.job.id,
    );
    if (already.length >= MAX_ARTIFACTS_PER_JOB) {
      return unprocessable(c, `A job may upload at most ${MAX_ARTIFACTS_PER_JOB} artifacts.`);
    }

    const body = new Uint8Array(await c.req.arrayBuffer());
    if (body.byteLength === 0) return unprocessable(c, "The artifact is empty.");
    if (body.byteLength > MAX_ARTIFACT_BYTES) {
      return unprocessable(
        c,
        `An artifact may be at most ${Math.floor(MAX_ARTIFACT_BYTES / (1024 * 1024))} MiB.`,
      );
    }

    const id = crypto.randomUUID();
    const file = `${found.job.id}-${id}.zip`;
    await found.store.objects.put(
      artifactKey(loaded.key, found.job.runId, file),
      body,
      "application/zip",
    );

    await found.store.artifacts.put(
      {
        id,
        version: 1,
        repo: loaded.key,
        runId: found.job.runId,
        runNumber: found.job.runNumber,
        jobId: found.job.id,
        jobName: found.job.name,
        name,
        sizeBytes: body.byteLength,
        file,
        createdAt: deps.now(),
      },
      0,
    );
    return sendJson(c, { name, size_in_bytes: body.byteLength }, 201);
  });

  api.get("/repos/:owner/:repo/actions/runs/:id/artifacts", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;

    const store = repoStore(loaded.key);
    const run = await runFromParam(store, c.req.param("id") ?? "");
    if (!run) return c.json({ message: "Not Found" }, 404);

    const artifacts = (await store.artifacts.list())
      .filter((artifact) => artifact.runId === run.id)
      .sort((left, right) => left.name.localeCompare(right.name));
    return sendJson(c, {
      total_count: artifacts.length,
      artifacts: artifacts.map((artifact) => artifactJson(deps, loaded.key, artifact)),
    });
  });

  api.get("/repos/:owner/:repo/actions/artifacts/:artifact_id", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;

    const artifact = await findArtifact(repoStore(loaded.key), c.req.param("artifact_id") ?? "");
    if (!artifact) return c.json({ message: "Not Found" }, 404);
    return sendJson(c, artifactJson(deps, loaded.key, artifact));
  });

  /** `gh run download` asks for a format; only zip exists, so anything else is refused. */
  api.get("/repos/:owner/:repo/actions/artifacts/:artifact_id/:format", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;
    if (c.req.param("format") !== "zip") {
      return apiError(c, 415, "Only the zip format is available.");
    }

    const store = repoStore(loaded.key);
    const artifact = await findArtifact(store, c.req.param("artifact_id") ?? "");
    if (!artifact) return c.json({ message: "Not Found" }, 404);

    const object = await store.objects.get(artifactKey(loaded.key, artifact.runId, artifact.file));
    if (!object) return apiError(c, 410, "This artifact has expired.");
    return c.body(object.body, 200, {
      "content-type": "application/zip",
      "content-disposition": `attachment; filename="${artifact.name}.zip"`,
      ...(object.size !== undefined ? { "content-length": String(object.size) } : {}),
    });
  });

  // ── the runner protocol (D41) ────────────────────────────────────────────
  // A worker leases one job, renews the lease while it works, streams its log, and reports
  // the result. Anything else is the reaper's business.

  /**
   * Mint a runner credential for one repository (D43).
   *
   * Whoever administers the repository may mint one. The credential it returns is
   * strictly weaker than the caller's own — one repository, no push, no person — so this
   * cannot hand out anything the caller did not already hold. Minting per machine is what
   * makes a retired worker revocable alone: its `jti` joins the same revocation list as
   * any other token (D24).
   */
  api.post("/repos/:owner/:repo/runner/token", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;

    if (!deps.tokenSecret) {
      return apiError(c, 500, "KORREKT_TOKEN_SECRET is not configured, so no token can be minted.");
    }

    const body = (await readJson(c)) ?? {};
    const requested =
      typeof body.expires_in === "number" && Number.isFinite(body.expires_in)
        ? body.expires_in
        : RUNNER_TOKEN_LIFETIME_SECONDS;
    const runner =
      typeof body.runner === "string" && body.runner ? body.runner.slice(0, 80) : undefined;

    const minted = mintRunnerToken({
      secret: deps.tokenSecret,
      repo: loaded.key,
      now: deps.now(),
      lifetimeSeconds: requested,
    });

    await auditRequest(c, deps, {
      action: "token.create",
      scope: loaded.key,
      target: loaded.key,
      detail: { kind: "runner", expires_at: minted.expiresAt, ...(runner ? { runner } : {}) },
    });

    return sendJson(
      c,
      {
        token: minted.token,
        repo: loaded.key,
        login: minted.claims.login,
        expires_at: iso(minted.expiresAt),
        // Named so a client does not have to guess what the credential is for.
        scopes: ["repo:read", "runner:lease", "runner:report"],
        ...(runner ? { runner } : {}),
      },
      201,
    );
  });

  api.post("/repos/:owner/:repo/runner/lease", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;

    const scope = runnerScopeOf(loaded.claims);
    if (scope.kind === "runner" && scope.capability) {
      // Leasing is the worker's own operation: a capability is already bound to one job
      // and has no business asking for a second (0046).
      return c.json({ message: "A job capability cannot lease another job." }, 403);
    }

    const body = (await readJson(c)) ?? {};
    const runner =
      typeof body.runner === "string" && body.runner
        ? body.runner.slice(0, 80)
        : loaded.claims.login;
    const store = repoStore(loaded.key);

    // Claim time is also the moment to hand back anything whose worker went quiet.
    await reapExpired(store, deps.now(), { publicUrl: deps.publicUrl });

    const job = await leaseJob(store, {
      runner,
      leasedBy: loaded.claims.login,
      now: deps.now(),
    });
    if (!job) return c.body(null, 204);

    // The job's credential (0046): normal token format, same secret, but bound to this
    // job and expiring with its timeout. The worker stops using its own credential for
    // everything the untrusted build can see.
    let capability:
      { token: string; expiresAt: number; ref: string; refProtected: boolean } | undefined;
    if (deps.tokenSecret) {
      const rules = await store.protections.list();
      const refProtected = isProtectedRef(rules, job.ref, loaded.meta.defaultBranch);
      const minted = mintCapability({
        secret: deps.tokenSecret,
        repo: loaded.key,
        sha: job.sha,
        ref: job.ref,
        refProtected,
        pipeline: job.runId,
        pipelineNumber: job.runNumber,
        job: job.id,
        jobName: job.name,
        login: loaded.claims.login,
        now: deps.now(),
        // Never outlive the job's own timeout, never be so short that a long job loses
        // it mid-step.
        lifetimeSeconds: Math.min(
          CAPABILITY_MAX_LIFETIME_SECONDS,
          Math.max(CAPABILITY_LIFETIME_SECONDS, job.timeoutSeconds + 60),
        ),
      });
      capability = {
        token: minted.token,
        expiresAt: minted.expiresAt,
        ref: job.ref,
        refProtected,
      };
    }

    return sendJson(c, {
      job: jobJson(deps, job, true),
      lease_seconds: LEASE_SECONDS,
      /** A token the workspace checkout can use; the worker's own credential. */
      checkout: {
        url: `${deps.publicUrl}/${loaded.key}.git`,
        sha: job.sha,
        ref: job.ref,
      },
      ...(capability
        ? {
            capability: {
              token: capability.token,
              expires_at: iso(capability.expiresAt),
              job_id: job.id,
              ref: capability.ref,
              ref_protected: capability.refProtected,
            },
          }
        : {}),
    });
  });

  const running = async (
    c: ApiContext,
  ): Promise<{ store: ReturnType<typeof repoStore>; job: Job } | Response> => {
    const jobId = c.req.param("id") ?? "";
    const store = repoStore(`${c.req.param("owner")}/${c.req.param("repo")}`);
    const job = await store.jobs.get(jobId);
    if (!job) return c.json({ message: "Not Found" }, 404);
    if (job.status !== "running") return c.json({ message: "This job is not leased." }, 409);
    return { store, job };
  };

  api.post("/repos/:owner/:repo/runner/jobs/:id/heartbeat", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;
    const denied = capabilityJobRefusal(c, c.req.param("id") ?? "");
    if (denied) return denied;
    const found = await running(c);
    if (found instanceof Response) return found;

    const ok = await heartbeat(found.store, found.job.id, loaded.claims.login, deps.now());
    return ok
      ? sendJson(c, { lease_seconds: LEASE_SECONDS })
      : c.json({ message: "Not Found" }, 404);
  });

  api.post("/repos/:owner/:repo/runner/jobs/:id/logs", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;
    const denied = capabilityJobRefusal(c, c.req.param("id") ?? "");
    if (denied) return denied;
    const found = await running(c);
    if (found instanceof Response) return found;

    const chunk = new TextEncoder().encode(await c.req.text());
    // One object per chunk, so an append is one PUT rather than a read-modify-write of the
    // whole log, and no replica keeps the file. The record counts the chunks and the bytes,
    // which is what bounds a runaway build without listing the bucket.
    for (let attempt = 0; attempt < 3; attempt++) {
      const job = attempt === 0 ? found.job : await found.store.jobs.get(found.job.id);
      if (!job) return c.json({ message: "Not Found" }, 404);
      const seen = job.logBytes ?? 0;
      if (seen >= MAX_LOG_BYTES) return c.body(null, 204);
      const allowed =
        chunk.length > MAX_LOG_BYTES - seen ? chunk.slice(0, MAX_LOG_BYTES - seen) : chunk;
      const sequence = job.logChunks ?? 0;
      await found.store.objects.put(
        logChunkKey(loaded.key, job.runId, job.id, sequence),
        allowed,
        "text/plain; charset=utf-8",
      );
      try {
        await found.store.jobs.put(
          {
            ...job,
            logChunks: sequence + 1,
            logBytes: seen + allowed.length,
            logFile: `${job.id}.log`,
            version: job.version + 1,
          },
          job.version,
        );
        return c.body(null, 204);
      } catch (error) {
        if (!(error instanceof ConflictError)) throw error;
      }
    }
    // The bytes may have landed without their index; the next append retries the row.
    return c.body(null, 204);
  });

  api.post("/repos/:owner/:repo/runner/jobs/:id/complete", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;

    const denied = capabilityJobRefusal(c, c.req.param("id") ?? "");
    if (denied) return denied;

    const wanted = await repoStore(loaded.key).jobs.get(c.req.param("id") ?? "");
    if (!wanted) return c.json({ message: "Not Found" }, 404);

    // A cancelled job is already settled: the run was stopped while this worker was still
    // building. The report is acknowledged with the record that stands, because a 404
    // would only make a worker retry a result nobody wants, and recording it would turn a
    // cancelled run green (D41).
    if (wanted.status === "cancelled") {
      if (wanted.leasedBy !== undefined && wanted.leasedBy !== loaded.claims.login) {
        return c.json({ message: "This job is not leased." }, 409);
      }
      await recordJobCheck(repoStore(loaded.key), wanted, {
        now: deps.now(),
        publicUrl: deps.publicUrl,
      });
      return sendJson(c, jobJson(deps, wanted, true));
    }

    const found = await running(c);
    if (found instanceof Response) return found;

    const body = (await readJson(c)) ?? {};
    const conclusion =
      body.conclusion === "success" ||
      body.conclusion === "failure" ||
      body.conclusion === "cancelled"
        ? body.conclusion
        : "failure";

    const updated = await completeJob(found.store, {
      jobId: found.job.id,
      leasedBy: loaded.claims.login,
      conclusion,
      ...(typeof body.exit_code === "number" ? { exitCode: body.exit_code } : {}),
      ...(typeof body.error === "string" ? { error: body.error } : {}),
      now: deps.now(),
    });
    if (!updated) return c.json({ message: "Not Found" }, 404);

    // The run's job is also a check on the commit, which is what blocks a merge (D38).
    // The record decides, not this request's body: a job a cancel already settled answers
    // "cancelled" even though the worker reported success.
    await recordJobCheck(found.store, updated, { now: deps.now(), publicUrl: deps.publicUrl });

    return sendJson(c, jobJson(deps, updated, true));
  });

  /** The queue's state, for a runner's own health endpoint and for the admin page. */
  api.get("/repos/:owner/:repo/runner/status", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;
    const store = repoStore(loaded.key);
    const jobs = await store.jobs.list();
    return sendJson(c, {
      queued: jobs.filter((job) => job.status === "queued").length,
      running: jobs.filter((job) => job.status === "running").length,
      oldest_queued_seconds: await (async () => {
        const oldest = jobs
          .filter((job) => job.status === "queued")
          .sort((left, right) => left.version - right.version)[0];
        const run = oldest ? await store.runs.get(oldest.runId) : undefined;
        return run ? Math.max(0, deps.now() - run.createdAt) : 0;
      })(),
    });
  });

  // A write check the handler above already performed; this keeps the shape consistent.
  void canWrite;
  void accessOf;
}
