import type { Hono } from "hono";

import { MergeQueueError } from "../../policy/merge-queue";
import type { MergeQueueRecord } from "../../store/types";
import {
  actorFromClaims,
  apiError,
  apiUrl,
  iso,
  loadRepo,
  sendJson,
  userJson,
  type ApiDeps,
  type ApiEnv,
} from "./helpers";

function entryJson(deps: ApiDeps, key: string, entry: MergeQueueRecord) {
  return {
    id: entry.pullNumber,
    pull_number: entry.pullNumber,
    state: entry.state,
    head_sha: entry.headSha,
    base_ref: entry.baseRef,
    enqueued_by: userJson(deps, entry.enqueuedBy.login),
    enqueued_at: iso(entry.enqueuedAt),
    updated_at: iso(entry.updatedAt),
    error: entry.error ?? null,
    merge_commit_sha: entry.mergeCommit ?? null,
    pull_request_url: apiUrl(deps, `/repos/${key}/pulls/${entry.pullNumber}`),
  };
}

export function registerMergeQueueRoutes(api: Hono<ApiEnv>, deps: ApiDeps): void {
  api.get("/repos/:owner/:repo/merge-queue", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;
    if (!deps.mergeQueue) return apiError(c, 500, "The merge queue is not configured");
    const entries = await deps.mergeQueue.list(loaded.key);
    return sendJson(
      c,
      entries.map((entry) => entryJson(deps, loaded.key, entry)),
    );
  });

  api.post("/repos/:owner/:repo/pulls/:number/enqueue", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;
    if (!deps.mergeQueue) return apiError(c, 500, "The merge queue is not configured");

    const number = Number(c.req.param("number"));
    if (!Number.isInteger(number) || number <= 0) return apiError(c, 404, "Not Found");
    const pull = await deps.store.repo(loaded.key).pulls.get(String(number));
    if (!pull) return apiError(c, 404, "Not Found");

    const body = (await c.req.json().catch(() => ({}))) as { sha?: unknown };
    if (typeof body.sha === "string" && body.sha !== pull.headSha) {
      return apiError(c, 409, "Head branch was modified. Review and try again.");
    }

    try {
      const entry = await deps.mergeQueue.enqueue(
        loaded.key,
        pull,
        actorFromClaims(loaded.claims, deps.publicUrl),
      );
      return sendJson(c, entryJson(deps, loaded.key, entry), 202);
    } catch (error) {
      if (error instanceof MergeQueueError) {
        return apiError(c, error.status, error.message);
      }
      throw error;
    }
  });

  api.delete("/repos/:owner/:repo/pulls/:number/enqueue", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;
    if (!deps.mergeQueue) return apiError(c, 500, "The merge queue is not configured");

    const number = Number(c.req.param("number"));
    if (!Number.isInteger(number) || number <= 0) return apiError(c, 404, "Not Found");
    try {
      await deps.mergeQueue.remove(loaded.key, number);
      return c.body(null, 204);
    } catch (error) {
      if (error instanceof MergeQueueError) {
        return apiError(c, error.status, error.message);
      }
      throw error;
    }
  });
}
