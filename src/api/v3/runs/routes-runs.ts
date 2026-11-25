import type { Hono } from "hono";

import { loadRepo, sendJson, type ApiDeps, type ApiEnv } from "../helpers";
import { jobJson, readJson, runJson } from "./shared";
import { queueRun } from "./queue-run";

export function registerRunCoreRoutes(api: Hono<ApiEnv>, deps: ApiDeps): void {
  const repoStore = (key: string) => deps.store.repo(key);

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
    return queueRun(c, deps, loaded, ref, event);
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
}
