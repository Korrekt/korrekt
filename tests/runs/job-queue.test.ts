import { describe, expect, test } from "bun:test";

import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  completeJob,
  heartbeat,
  leaseJob,
  reapAll,
  reapExpired,
  LEASE_SECONDS,
  MAX_ATTEMPTS,
  QUEUE_DEADLINE_SECONDS,
} from "../../src/ci/queue";
import { contextResults } from "../../src/policy/checks";
import { createJsonlStore } from "../../src/store/store";
import { NOW, SHA, dirs, repo, start } from "./fixtures";

describe("the job queue", () => {
  test("a job is leased once, and its needs gate the next one", async () => {
    const store = repo();
    await start(store, true);

    const first = await leaseJob(store, { runner: "w1", leasedBy: "octocat", now: NOW });
    expect(first?.name).toBe("build");
    // `after` needs `build`, which is still running.
    expect(await leaseJob(store, { runner: "w2", leasedBy: "octocat", now: NOW })).toBeUndefined();

    await completeJob(store, {
      jobId: first!.id,
      leasedBy: "octocat",
      conclusion: "success",
      now: NOW + 1,
    });
    const second = await leaseJob(store, { runner: "w2", leasedBy: "octocat", now: NOW + 2 });
    expect(second?.name).toBe("after");
  });

  test("the run turns green only when every job is done", async () => {
    const store = repo();
    const run = await start(store);
    const job = (await leaseJob(store, { runner: "w1", leasedBy: "octocat", now: NOW }))!;
    await completeJob(store, {
      jobId: job.id,
      leasedBy: "octocat",
      conclusion: "success",
      now: NOW + 1,
    });

    expect((await store.runs.get(run.id))?.status).toBe("success");
  });

  test("one failure fails the run immediately", async () => {
    const store = repo();
    const run = await start(store, true);
    const job = (await leaseJob(store, { runner: "w1", leasedBy: "octocat", now: NOW }))!;
    await completeJob(store, {
      jobId: job.id,
      leasedBy: "octocat",
      conclusion: "failure",
      now: NOW + 1,
    });
    expect((await store.runs.get(run.id))?.status).toBe("failure");
  });

  test("a lease expires back into the queue, and after the last attempt the job fails", async () => {
    const store = repo();
    const run = await start(store);

    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      const leased = (await leaseJob(store, {
        runner: `w${attempt}`,
        leasedBy: "octocat",
        now: NOW + attempt * 1000,
      }))!;
      expect(leased.attempts).toBe(attempt);

      const result = await reapExpired(store, NOW + attempt * 1000 + LEASE_SECONDS + 1);
      expect(result.requeued + result.failed).toBe(1);

      if (attempt < MAX_ATTEMPTS) expect((await store.jobs.get(leased.id))?.status).toBe("queued");
      else expect((await store.jobs.get(leased.id))?.status).toBe("failure");
    }

    expect((await store.runs.get(run.id))?.status).toBe("failure");
  });

  test("a heartbeat keeps a lease alive past the original deadline", async () => {
    const store = repo();
    await start(store);
    const job = (await leaseJob(store, { runner: "w1", leasedBy: "octocat", now: NOW }))!;

    expect(await heartbeat(store, job.id, "octocat", NOW + 60)).toBe(true);
    // Half-way through the renewed lease, nothing to reclaim.
    expect(await reapExpired(store, NOW + 60 + LEASE_SECONDS - 1)).toEqual({
      requeued: 0,
      failed: 0,
    });
    // …and a heartbeat from someone else does not extend it.
    expect(await heartbeat(store, job.id, "someone-else", NOW + 100)).toBe(false);
  });

  // Without this, a queue with no worker polling never ages at all: `reapExpired` used to
  // be reached only from the lease route, so the job a required check waits on stayed
  // `queued` for as long as the forge ran.
  test("a job no worker ever leased is failed after the queue deadline", async () => {
    const store = repo();
    const run = await start(store);
    const publicUrl = "http://github.localhost";

    expect(await reapExpired(store, NOW + QUEUE_DEADLINE_SECONDS - 1, { publicUrl })).toEqual({
      requeued: 0,
      failed: 0,
    });

    expect(await reapExpired(store, NOW + QUEUE_DEADLINE_SECONDS + 1, { publicUrl })).toEqual({
      requeued: 0,
      failed: 1,
    });

    const job = (await store.jobs.list())[0]!;
    expect(job.status).toBe("failure");
    expect(job.conclusion).toBe("failure");
    expect(job.error).toContain("no worker leased this job");
    expect((await store.runs.get(run.id))?.status).toBe("failure");

    // The check a merge gate waits on stops being silent: it has a result, and that
    // result is the truth — the commit was never verified.
    const check = (await store.checkRuns.list()).find((candidate) => candidate.name === "build");
    expect(check?.conclusion).toBe("failure");
    expect(check?.headSha).toBe(SHA);
    expect((await contextResults(store, SHA)).get("build")?.state).toBe("failure");

    // A worker that arrives afterwards cannot pick the job back up.
    expect(
      await leaseJob(store, { runner: "late", leasedBy: "octocat", now: NOW + 5000 }),
    ).toBeUndefined();
  });

  test("a job waiting on its dependency is not mistaken for a job nobody leased", async () => {
    const store = repo();
    const run = await start(store, true);
    const build = (await leaseJob(store, { runner: "w1", leasedBy: "octocat", now: NOW }))!;

    // The dependency took five deadlines; `after` could not have been leased in that time,
    // so its wait starts when `build` finished rather than when the run was created.
    await completeJob(store, {
      jobId: build.id,
      leasedBy: "octocat",
      conclusion: "success",
      now: NOW + 5 * QUEUE_DEADLINE_SECONDS,
    });
    const reaped = await reapExpired(store, NOW + 5 * QUEUE_DEADLINE_SECONDS + 1);
    expect(reaped.failed).toBe(0);

    const after = (await store.jobs.list()).find((job) => job.name === "after")!;
    expect(after.status).toBe("queued");
    // The run is back to waiting for a worker: `build` is green, `after` has not started.
    expect((await store.runs.get(run.id))?.status).toBe("queued");

    const leased = await leaseJob(store, {
      runner: "w2",
      leasedBy: "octocat",
      now: NOW + 5 * QUEUE_DEADLINE_SECONDS + 2,
    });
    expect(leased?.name).toBe("after");
  });

  test("the deployment-wide pass reaps repositories nobody is polling", async () => {
    const dir = mkdtempSync(join(tmpdir(), "korrekt-runs-reap-"));
    dirs.push(dir);
    const store = createJsonlStore({ dataDir: dir, lock: false });
    await store.repositories.put(
      {
        id: "acme/widgets",
        key: "acme/widgets",
        description: "",
        private: false,
        archived: false,
        defaultBranch: "main",
        createdAt: NOW,
        updatedAt: NOW,
        createdBy: { sub: "user-1", login: "octocat" },
        version: 1,
      },
      0,
    );
    await start(store.repo("acme/widgets"));

    const report = await reapAll(store, {
      now: NOW + QUEUE_DEADLINE_SECONDS + 1,
      publicUrl: "http://github.localhost",
    });
    expect(report).toMatchObject({ repositories: 1, failed: 1, requeued: 0 });
    expect((await store.repo("acme/widgets").jobs.list())[0]!.status).toBe("failure");
  });
});
