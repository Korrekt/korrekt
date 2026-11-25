import type { Hono } from "hono";

import { accessOf, canWrite, loadRepo, sendJson, type ApiDeps, type ApiEnv } from "../helpers";
import { MAX_LOG_BYTES } from "../../../ci/logs";
import { ConflictError } from "../../../store/jsonl";
import { logChunkKey } from "../../../store/objects";
import { completeJob, heartbeat, recordJobCheck, LEASE_SECONDS } from "../../../ci/queue";
import { capabilityJobRefusal, jobJson, readJson, running } from "./shared";

export function registerRunnerJobRoutes(api: Hono<ApiEnv>, deps: ApiDeps): void {
  const repoStore = (key: string) => deps.store.repo(key);

  api.post("/repos/:owner/:repo/runner/jobs/:id/heartbeat", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;
    const denied = capabilityJobRefusal(c, c.req.param("id") ?? "");
    if (denied) return denied;
    const found = await running(c, deps);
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
    const found = await running(c, deps);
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

    const found = await running(c, deps);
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
