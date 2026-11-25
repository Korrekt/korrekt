import type { Hono } from "hono";

import { CHECK_CONCLUSIONS } from "../../../policy/checks";
import type { CheckRunRecord, StatusRecord } from "../../../store/types";
import {
  loadRepo,
  numericId,
  sendJson,
  unprocessable,
  type ApiDeps,
  type ApiEnv,
} from "../helpers";
import { checkRunJson, statusJson } from "./checks";
import { readJson } from "./shared";

export function registerCheckWriteRoutes(api: Hono<ApiEnv>, deps: ApiDeps): void {
  /**
   * Reporting a result (D38). Accepted from any caller who may write the repository —
   * in practice a runner token, which is the same credential with a narrower claim.
   */
  api.post("/repos/:owner/:repo/check-runs", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;

    const body = await readJson(c);
    if (!body) return unprocessable(c, "A JSON body is required.");

    const name = typeof body.name === "string" ? body.name.trim() : "";
    const headSha = typeof body.head_sha === "string" ? body.head_sha.trim() : "";
    const status = body.status;
    if (!name || !/^[A-Za-z0-9._ -]{1,100}$/.test(name)) {
      return unprocessable(c, "A check name is required (letters, digits, dot, dash, space).");
    }
    if (!/^[0-9a-f]{7,64}$/i.test(headSha)) {
      return unprocessable(c, "head_sha must be a commit id.");
    }
    if (status !== "queued" && status !== "in_progress" && status !== "completed") {
      return unprocessable(c, "status must be queued, in_progress or completed.");
    }
    const conclusion =
      typeof body.conclusion === "string" &&
      (CHECK_CONCLUSIONS as string[]).includes(body.conclusion)
        ? (body.conclusion as (typeof CHECK_CONCLUSIONS)[number])
        : undefined;
    if (status === "completed" && !conclusion) {
      return unprocessable(c, "A completed check needs a conclusion.");
    }

    const now = deps.now();
    const existing =
      typeof body.external_id === "string"
        ? (await deps.store.repo(loaded.key).checkRuns.list()).find(
            (run) => run.externalId === body.external_id,
          )
        : undefined;

    const run: CheckRunRecord = {
      id: existing?.id ?? crypto.randomUUID(),
      version: (existing?.version ?? 0) + 1,
      name,
      headSha,
      status,
      ...(conclusion ? { conclusion } : {}),
      ...(typeof body.external_id === "string" ? { externalId: body.external_id } : {}),
      ...(typeof body.details_url === "string" ? { detailsUrl: body.details_url } : {}),
      startedAt: existing?.startedAt ?? now,
      ...(status === "completed" ? { completedAt: now } : {}),
      ...(typeof body.output === "object" && body.output !== null
        ? {
            output: {
              ...(typeof body.output.title === "string"
                ? { title: body.output.title.slice(0, 200) }
                : {}),
              ...(typeof body.output.summary === "string"
                ? { summary: body.output.summary.slice(0, 2000) }
                : {}),
            },
          }
        : {}),
      runner: loaded.claims.login,
    };
    await deps.store.repo(loaded.key).checkRuns.put(run, existing?.version ?? 0);

    return sendJson(c, checkRunJson(deps, loaded.key, run), 201);
  });

  api.patch("/repos/:owner/:repo/check-runs/:check_run_id", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;

    const repo = deps.store.repo(loaded.key);
    const requested = c.req.param("check_run_id") ?? "";
    // The JSON id is the numeric one `gh` sees; accept either that or the record id.
    const run =
      (await repo.checkRuns.get(requested)) ??
      (await repo.checkRuns.list()).find(
        (candidate) => String(numericId(candidate.id)) === requested,
      );
    if (!run) return c.json({ message: "Not Found" }, 404);

    const body = await readJson(c);
    if (!body) return unprocessable(c, "A JSON body is required.");

    const status =
      body.status === "queued" || body.status === "in_progress" || body.status === "completed"
        ? body.status
        : run.status;
    const conclusion =
      typeof body.conclusion === "string" &&
      (CHECK_CONCLUSIONS as string[]).includes(body.conclusion)
        ? (body.conclusion as (typeof CHECK_CONCLUSIONS)[number])
        : run.conclusion;
    if (status === "completed" && !conclusion) {
      return unprocessable(c, "A completed check needs a conclusion.");
    }

    const updated: CheckRunRecord = {
      ...run,
      status,
      ...(conclusion ? { conclusion } : {}),
      ...(typeof body.details_url === "string" ? { detailsUrl: body.details_url } : {}),
      ...(status === "completed" ? { completedAt: deps.now() } : {}),
      version: run.version + 1,
    };
    await repo.checkRuns.put(updated, run.version);
    return sendJson(c, checkRunJson(deps, loaded.key, updated));
  });

  api.post("/repos/:owner/:repo/statuses/:sha", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;

    const body = await readJson(c);
    if (!body) return unprocessable(c, "A JSON body is required.");

    const state = body.state;
    const context = typeof body.context === "string" ? body.context.trim() : "default";
    if (state !== "error" && state !== "failure" && state !== "pending" && state !== "success") {
      return unprocessable(c, "state must be error, failure, pending or success.");
    }
    if (!context) return unprocessable(c, "A context is required.");

    const status: StatusRecord = {
      id: crypto.randomUUID(),
      version: 1,
      sha: c.req.param("sha") ?? "",
      state,
      context,
      ...(typeof body.description === "string"
        ? { description: body.description.slice(0, 140) }
        : {}),
      ...(typeof body.target_url === "string" ? { targetUrl: body.target_url } : {}),
      creator: loaded.claims.login,
      createdAt: deps.now(),
    };
    await deps.store.repo(loaded.key).statuses.put(status, 0);
    return sendJson(c, await statusJson(deps, loaded.key, status), 201);
  });
}
