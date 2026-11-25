import type { Hono } from "hono";

import {
  apiError,
  auditRequest,
  loadRepo,
  sendJson,
  unprocessable,
  type ApiDeps,
  type ApiEnv,
} from "../helpers";
import { loadPipelineAt } from "../../../ci/source";
import { cancelRun, createRun } from "../../../ci/queue";
import { queueRun } from "./queue-run";
import { isThisWorkflow, readJson, runFromParam, workflowRunJson } from "./shared";

export function registerRunControlRoutes(api: Hono<ApiEnv>, deps: ApiDeps): void {
  const repoStore = (key: string) => deps.store.repo(key);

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
    return queueRun(c, deps, loaded, `refs/heads/${branch}`, "workflow_dispatch");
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
}
