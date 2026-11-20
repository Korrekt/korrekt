import type { Hono } from "hono";

import {
  accessOf,
  apiError,
  auditRequest,
  canWrite,
  iso,
  loadRepo,
  sendJson,
  unprocessable,
  type ApiContext,
  type ApiDeps,
  type ApiEnv,
} from "./helpers";
import { parsePipeline } from "../../ci/config";
import {
  completeJob,
  createRun,
  heartbeat,
  leaseJob,
  reapExpired,
  LEASE_SECONDS,
} from "../../ci/queue";
import type { JobRecord as Job, RunRecord as Run } from "../../store/types";
import { log } from "../../lib/logger";

async function readJson(c: ApiContext): Promise<Record<string, any> | undefined> {
  try {
    const value = (await c.req.json()) as unknown;
    return typeof value === "object" && value !== null
      ? (value as Record<string, any>)
      : undefined;
  } catch {
    return undefined;
  }
}

/** Reads a file at a commit by walking one tree level at a time (max three deep). */
async function fileAtCommit(
  deps: ApiDeps,
  key: string,
  commitId: string,
  path: string,
): Promise<string | undefined> {
  let current = commitId;

  for (const [index, segment] of path.split("/").entries()) {
    const tree = await deps.enroute.listTree(key, current);
    const entry = tree.entries.find(
      (candidate) => candidate.path === segment && candidate.kind === (index === path.split("/").length - 1 ? "blob" : "tree"),
    );
    if (!entry) return undefined;

    if (index === path.split("/").length - 1) {
      const object = await deps.enroute.getObject(key, entry.objectId, { maxBytes: 256 * 1024 });
      if (object.header.kind !== "blob") return undefined;
      return new TextDecoder().decode(object.data);
    }

    // A subtree's tree id is the entry's object id.
    current = entry.objectId;
  }

  return undefined;
}

function runJson(deps: ApiDeps, run: Run): Record<string, unknown> {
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
    html_url: `${deps.publicUrl}/${run.repo}/runs/${run.number}`,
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
   * Triggers a run at a ref. `.korrekt/ci.yml` is read from that commit, so a run always
   * describes the pipeline that was committed with the code it tests.
   */
  api.post("/repos/:owner/:repo/runs", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;

    const body = (await readJson(c)) ?? {};
    const ref = typeof body.ref === "string" && body.ref ? body.ref : `refs/heads/${loaded.meta.defaultBranch}`;

    const refs = await deps.enroute.listRefs(loaded.key);
    const sha =
      refs.refs.find((candidate) => candidate.name === ref)?.objectId ??
      refs.refs.find((candidate) => candidate.name === refs.defaultBranch)?.objectId;
    if (!sha) return unprocessable(c, `No ref ${ref} in this repository.`);

    const source = await fileAtCommit(deps, loaded.key, sha, ".korrekt/ci.yml").catch(
      (error: unknown) => {
        log.warn("could not read the pipeline", { error });
        return undefined;
      },
    );
    if (source === undefined) {
      return unprocessable(
        c,
        "This commit has no .korrekt/ci.yml, so there is no pipeline to run.",
      );
    }

    const parsed = parsePipeline(source);
    if (!parsed.ok) {
      return c.json({ message: "The pipeline is not valid.", errors: parsed.errors }, 422);
    }

    const run = createRun(repoStore(loaded.key), {
      repo: loaded.key,
      sha,
      ref,
      event: body.event === "pull_request" || body.event === "workflow_dispatch" ? body.event : "push",
      pipeline: parsed.pipeline,
      createdBy: loaded.claims.login,
      now: deps.now(),
    });

    auditRequest(c, deps, {
      action: "run.create",
      claims: loaded.claims,
      scope: loaded.key,
      target: `${loaded.key}#${run.number}`,
      detail: { sha, jobs: run.jobCount },
    });
    return sendJson(c, runJson(deps, run), 201);
  });

  api.get("/repos/:owner/:repo/runs", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;

    const runs = repoStore(loaded.key)
      .runs.list()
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
    const run = store.runs.list().find((candidate) => candidate.number === number);
    if (!run) return c.json({ message: "Not Found" }, 404);

    const jobs = store.jobs
      .list()
      .filter((job) => job.runId === run.id)
      .sort((left, right) => left.name.localeCompare(right.name));

    return sendJson(c, {
      ...runJson(deps, run),
      jobs: jobs.map((job) => jobJson(deps, job, true)),
    });
  });

  // ── the runner protocol (D41) ────────────────────────────────────────────
  // A worker leases one job, renews the lease while it works, streams its log, and reports
  // the result. Anything else is the reaper's business.

  api.post("/repos/:owner/:repo/runner/lease", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;

    const body = (await readJson(c)) ?? {};
    const runner = typeof body.runner === "string" && body.runner ? body.runner.slice(0, 80) : loaded.claims.login;
    const store = repoStore(loaded.key);

    // Claim time is also the moment to hand back anything whose worker went quiet.
    reapExpired(store, deps.now());

    const job = leaseJob(store, {
      runner,
      leasedBy: loaded.claims.login,
      now: deps.now(),
    });
    if (!job) return c.body(null, 204);

    return sendJson(c, {
      job: jobJson(deps, job, true),
      lease_seconds: LEASE_SECONDS,
      /** A token the workspace checkout can use; the worker's own credential. */
      checkout: {
        url: `${deps.publicUrl}/${loaded.key}.git`,
        sha: job.sha,
        ref: job.ref,
      },
    });
  });

  const running = (c: ApiContext): { store: ReturnType<typeof repoStore>; job: Job } | Response => {
    const jobId = c.req.param("id") ?? "";
    const store = repoStore(`${c.req.param("owner")}/${c.req.param("repo")}`);
    const job = store.jobs.get(jobId);
    if (!job) return c.json({ message: "Not Found" }, 404);
    if (job.status !== "running") return c.json({ message: "This job is not leased." }, 409);
    return { store, job };
  };

  api.post("/repos/:owner/:repo/runner/jobs/:id/heartbeat", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;
    const found = running(c);
    if (found instanceof Response) return found;

    const ok = heartbeat(found.store, found.job.id, loaded.claims.login, deps.now());
    return ok ? sendJson(c, { lease_seconds: LEASE_SECONDS }) : c.json({ message: "Not Found" }, 404);
  });

  api.post("/repos/:owner/:repo/runner/jobs/:id/logs", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;
    const found = running(c);
    if (found instanceof Response) return found;

    const chunk = await c.req.text();
    const dir = found.store.runDir(found.job.runId);
    const file = `${found.job.id}.log`;
    const handle = Bun.file(`${dir}/${file}`);
    const existing = (await handle.exists()) ? await handle.text() : "";
    // Bounded per job: a runaway build should not fill the disk.
    const combined = (existing + chunk).slice(0, 4 * 1024 * 1024);
    await Bun.write(`${dir}/${file}`, combined);

    if (found.job.logFile !== file) {
      found.store.jobs.put(
        { ...found.job, logFile: file, version: found.job.version + 1 },
        found.job.version,
      );
    }
    return c.body(null, 204);
  });

  api.post("/repos/:owner/:repo/runner/jobs/:id/complete", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;
    const found = running(c);
    if (found instanceof Response) return found;

    const body = (await readJson(c)) ?? {};
    const conclusion =
      body.conclusion === "success" || body.conclusion === "failure" || body.conclusion === "cancelled"
        ? body.conclusion
        : "failure";

    const updated = completeJob(found.store, {
      jobId: found.job.id,
      leasedBy: loaded.claims.login,
      conclusion,
      ...(typeof body.exit_code === "number" ? { exitCode: body.exit_code } : {}),
      ...(typeof body.error === "string" ? { error: body.error } : {}),
      now: deps.now(),
    });
    if (!updated) return c.json({ message: "Not Found" }, 404);

    // The run's job is also a check on the commit, which is what blocks a merge (D38).
    const run = found.store.runs.get(updated.runId);
    if (run) {
      const existing = found.store.checkRuns
        .list()
        .find((check) => check.headSha === run.sha && check.name === updated.name);
      found.store.checkRuns.put(
        {
          id: existing?.id ?? crypto.randomUUID(),
          version: (existing?.version ?? 0) + 1,
          name: updated.name.slice(0, 100),
          headSha: run.sha,
          status: "completed",
          conclusion: conclusion === "success" ? "success" : conclusion === "cancelled" ? "cancelled" : "failure",
          startedAt: updated.startedAt ?? deps.now(),
          completedAt: updated.completedAt ?? deps.now(),
          ...(updated.logFile
            ? { detailsUrl: `${deps.publicUrl}/${updated.repo}/runs/${updated.runNumber}` }
            : {}),
          runner: updated.runner,
        },
        existing?.version ?? 0,
      );
    }

    return sendJson(c, jobJson(deps, updated, true));
  });

  /** The queue's state, for a runner's own health endpoint and for the admin page. */
  api.get("/repos/:owner/:repo/runner/status", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;
    const store = repoStore(loaded.key);
    const jobs = store.jobs.list();
    return sendJson(c, {
      queued: jobs.filter((job) => job.status === "queued").length,
      running: jobs.filter((job) => job.status === "running").length,
      oldest_queued_seconds: (() => {
        const oldest = jobs
          .filter((job) => job.status === "queued")
          .sort((left, right) => left.version - right.version)[0];
        const run = oldest ? store.runs.get(oldest.runId) : undefined;
        return run ? Math.max(0, deps.now() - run.createdAt) : 0;
      })(),
    });
  });

  // A write check the handler above already performed; this keeps the shape consistent.
  void canWrite;
  void accessOf;
}
