import type { Hono } from "hono";

import { apiUrl, iso, loadRepo, sendJson, type ApiDeps, type ApiEnv } from "../helpers";
import { isThisWorkflow, workflowJobJson, workflowJson, workflowRunJson } from "./shared";

export function registerActionRoutes(api: Hono<ApiEnv>, deps: ApiDeps): void {
  const repoStore = (key: string) => deps.store.repo(key);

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
}
