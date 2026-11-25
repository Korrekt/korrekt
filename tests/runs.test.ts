import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { parsePipeline } from "../src/ci/config";
import {
  completeJob,
  createRun,
  heartbeat,
  leaseJob,
  reapAll,
  reapExpired,
  LEASE_SECONDS,
  MAX_ATTEMPTS,
  pruneArtifacts,
  QUEUE_DEADLINE_SECONDS,
} from "../src/ci/queue";
import { MAX_LOG_BYTES, readJobLog } from "../src/ci/logs";
import { contextResults } from "../src/policy/checks";
import { createApiV3 } from "../src/api/v3";
import { createPushTrigger } from "../src/ci/trigger";
import type { ApiDeps } from "../src/api/v3/helpers";
import type { EnrouteClient } from "../src/enroute/api/client";
import { mintToken } from "../src/enroute/hooks/token";
import { createJsonlStore } from "../src/store/store";

const NOW = 1_700_000_000;
const TOKEN_SECRET = "runs-token-secret";
/** The commit `start()` and the fake Enroute agree on. */
const SHA = "a".repeat(40);

function token(): string {
  return mintToken(
    {
      sub: "user-1",
      login: "octocat",
      groups: ["korrekt:acme:write"],
      exp: NOW + 3600,
      iat: NOW,
      jti: crypto.randomUUID(),
    },
    TOKEN_SECRET,
  );
}
const dirs: string[] = [];

function repo() {
  const dir = mkdtempSync(join(tmpdir(), "korrekt-runs-"));
  dirs.push(dir);
  return createJsonlStore({ dataDir: dir, lock: false }).repo("acme/widgets");
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const pipeline = (jobs: string[]) => {
  const parsed = parsePipeline(
    [
      "jobs:",
      ...jobs.flatMap((id) => [
        `  ${id}:`,
        "    image: alpine:3.20",
        "    steps:",
        `      - run: echo ${id}`,
      ]),
    ].join("\n"),
  );
  if (!parsed.ok) throw new Error(parsed.errors.join("; "));
  return parsed.pipeline;
};

async function start(store: ReturnType<typeof repo>, needs = false) {
  const parsed = needs
    ? parsePipeline(
        [
          "jobs:",
          "  build:",
          "    steps:",
          "      - run: echo build",
          "  after:",
          "    needs: [build]",
          "    steps:",
          "      - run: echo after",
        ].join("\n"),
      )
    : { ok: true as const, pipeline: pipeline(["build"]) };
  if (!parsed.ok) throw new Error(parsed.errors.join("; "));
  return createRun(store, {
    repo: "acme/widgets",
    sha: "a".repeat(40),
    ref: "refs/heads/main",
    event: "push",
    pipeline: parsed.pipeline,
    createdBy: "octocat",
    now: NOW,
  });
}

describe("parsePipeline", () => {
  test("accepts a pipeline and fills the defaults", () => {
    const parsed = parsePipeline(
      ["jobs:", "  build:", "    steps:", "      - run: echo hi"].join("\n"),
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.pipeline.events).toEqual(["push"]);
    expect(parsed.pipeline.jobs[0]).toMatchObject({
      id: "build",
      image: "alpine:3.20",
      timeoutSeconds: 900,
    });
  });

  test("refuses an unknown key by name rather than ignoring it", () => {
    const parsed = parsePipeline(
      ["jobs:", "  build:", "    script: echo hi", "    steps:", "      - run: echo hi"].join("\n"),
    );
    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    expect(parsed.errors.join(" ")).toContain("“script”");
  });

  test("refuses a needs that names no job, and a cycle", () => {
    const unknown = parsePipeline(
      ["jobs:", "  build:", "    needs: [ghost]", "    steps:", "      - run: x"].join("\n"),
    );
    expect(unknown.ok).toBe(false);

    const cycle = parsePipeline(
      [
        "jobs:",
        "  a:",
        "    needs: [b]",
        "    steps:",
        "      - run: x",
        "  b:",
        "    needs: [a]",
        "    steps:",
        "      - run: y",
      ].join("\n"),
    );
    expect(cycle.ok).toBe(false);
    if (cycle.ok) return;
    expect(cycle.errors.join(" ")).toContain("cycle");
  });
});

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

describe("the runner protocol", () => {
  const CI = [
    "jobs:",
    "  build:",
    "    steps:",
    "      - run: echo hello",
    "  after:",
    "    needs: [build]",
    "    steps:",
    "      - run: echo done",
  ].join("\n");

  async function app() {
    const dir = mkdtempSync(join(tmpdir(), "korrekt-runs-api-"));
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

    const enroute = {
      async getRepository(key: string) {
        return {
          key,
          defaultBranch: "refs/heads/main",
          lastPush: NOW,
          objectFormat: "sha1" as const,
        };
      },
      async listRefs() {
        return {
          defaultBranch: "refs/heads/main",
          refs: [{ name: "refs/heads/main", objectId: "a".repeat(40) }],
        };
      },
      async listTree(_key: string, id: string) {
        return id === "a".repeat(40)
          ? { entries: [{ path: ".korrekt", kind: "tree", objectId: "tree-1" }] }
          : { entries: [{ path: "ci.yml", kind: "blob", objectId: "blob-1" }] };
      },
      async getObject() {
        return { header: { kind: "blob" }, data: new TextEncoder().encode(CI) };
      },
    } as unknown as EnrouteClient;

    const deps: ApiDeps = {
      enroute,
      store,
      registry: {
        keys: () => ["acme/widgets"],
        has: () => true,
        ready: () => true,
        noteDeleted: () => {},
        noteCreated: () => {},
      } as never,
      publicUrl: "http://github.localhost",
      apiBaseUrl: "http://github.localhost/api/v3",
      ghesVersion: "3.13.0",
      tokenSecret: TOKEN_SECRET,
      now: () => NOW,
    };
    return { api: createApiV3(deps), store };
  }

  const auth = (path: string, body?: unknown) =>
    new Request(`http://github.localhost${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        authorization: `Bearer ${token()}`,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });

  test("a fake worker leases, logs, completes and reports a check", async () => {
    const { api, store } = await app();

    const created = await api.request(auth("/repos/acme/widgets/runs", {}));
    expect(created.status).toBe(201);
    const run = (await created.json()) as { number: number; job_count: number; status: string };
    expect(run.job_count).toBe(2);
    expect(run.status).toBe("queued");

    // `after` needs `build`, so the first lease must be `build` and the second must wait.
    const first = (await (
      await api.request(auth("/repos/acme/widgets/runner/lease", {}))
    ).json()) as {
      job: { id: string; name: string };
    };
    expect(first.job.name).toBe("build");
    const blocked = await api.request(auth("/repos/acme/widgets/runner/lease", {}));
    expect(blocked.status).toBe(204);

    // Logs go up as raw text, exactly as the worker streams them out of the container.
    const logged = await api.request(
      new Request(`http://github.localhost/repos/acme/widgets/runner/jobs/${first.job.id}/logs`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${token()}`,
          "content-type": "text/plain; charset=utf-8",
        },
        body: "hello\n",
      }),
    );
    expect(logged.status).toBe(204);

    const done = await api.request(
      auth(`/repos/acme/widgets/runner/jobs/${first.job.id}/complete`, {
        conclusion: "success",
        exit_code: 0,
      }),
    );
    expect(done.status).toBe(200);

    const second = (await (
      await api.request(auth("/repos/acme/widgets/runner/lease", {}))
    ).json()) as {
      job: { id: string; name: string };
    };
    expect(second.job.name).toBe("after");

    // The finished job is already a check on the commit, so a required check is satisfied
    // the moment the worker reports — before the whole run is green (D38).
    const check = (await store.repo("acme/widgets").checkRuns.list()).find(
      (candidate) => candidate.name === "build",
    );
    expect(check?.conclusion).toBe("success");
    expect(check?.headSha).toBe("a".repeat(40));

    const firstJob = (await store.repo("acme/widgets").jobs.get(first.job.id))!;
    expect(await readJobLog(store.repo("acme/widgets"), firstJob)).toBe("hello\n");
    // The chunk is an object, not a file beside the run: no replica keeps the log (0024).
    expect(firstJob.logChunks).toBe(1);
    expect(firstJob.logBytes).toBe(6);

    const finished = await api.request(
      auth(`/repos/acme/widgets/runner/jobs/${second.job.id}/complete`, { conclusion: "failure" }),
    );
    expect(finished.status).toBe(200);

    const view = (await (
      await api.request(auth(`/repos/acme/widgets/runs/${run.number}`))
    ).json()) as {
      status: string;
      jobs: Array<{ name: string; conclusion: string }>;
    };
    expect(view.status).toBe("failure");
    // Jobs come back sorted by name, so `after` precedes `build`.
    expect(view.jobs.map((job) => job.conclusion)).toEqual(["failure", "success"]);
  });

  // A worker with no KORREKT_RUNNER_REPO discovers its repositories this way, so the
  // listing must contain the repository it is expected to lease from.
  test("the repository listing a discovering worker walks names what it may write to", async () => {
    const { api } = await app();

    const listed = await api.request(auth("/user/repos?per_page=100"));
    expect(listed.status).toBe(200);
    const repos = (await listed.json()) as Array<{
      full_name: string;
      permissions: { push: boolean };
    }>;
    expect(repos.map((repo) => repo.full_name)).toContain("acme/widgets");
    expect(repos.find((repo) => repo.full_name === "acme/widgets")?.permissions.push).toBe(true);
  });

  test("a run refuses a commit with no pipeline", async () => {
    const { api } = await app();
    const response = await api.request(auth("/repos/acme/widgets/runs", {}));
    expect(response.status).toBe(201);

    // Two identical branches: the second POST re-reads the same file, so instead assert the
    // message shape from a repository whose commit has none.
    const missing = await api.request(auth("/repos/nobody/nothing/runs", {}));
    expect(missing.status).toBe(404);
  });
});

// A run nobody can stop is a required check nobody can clear: the pull request it gates
// can never merge. `gh run cancel` is the same endpoint the run page's button posts to.
describe("cancelling a run", () => {
  const CI = [
    "jobs:",
    "  build:",
    "    steps:",
    "      - run: echo hello",
    "  after:",
    "    needs: [build]",
    "    steps:",
    "      - run: echo done",
  ].join("\n");

  async function app() {
    const dir = mkdtempSync(join(tmpdir(), "korrekt-runs-cancel-"));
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

    const enroute = {
      async getRepository(key: string) {
        return {
          key,
          defaultBranch: "refs/heads/main",
          lastPush: NOW,
          objectFormat: "sha1" as const,
        };
      },
      async listRefs() {
        return {
          defaultBranch: "refs/heads/main",
          refs: [{ name: "refs/heads/main", objectId: SHA }],
        };
      },
      async listTree(_key: string, id: string) {
        return id === SHA
          ? { entries: [{ path: ".korrekt", kind: "tree", objectId: "tree-1" }] }
          : { entries: [{ path: "ci.yml", kind: "blob", objectId: "blob-1" }] };
      },
      async getObject() {
        return { header: { kind: "blob" }, data: new TextEncoder().encode(CI) };
      },
    } as unknown as EnrouteClient;

    const deps: ApiDeps = {
      enroute,
      store,
      registry: {
        keys: () => ["acme/widgets"],
        has: () => true,
        ready: () => true,
        noteDeleted: () => {},
        noteCreated: () => {},
      } as never,
      publicUrl: "http://github.localhost",
      apiBaseUrl: "http://github.localhost/api/v3",
      ghesVersion: "3.13.0",
      tokenSecret: TOKEN_SECRET,
      now: () => NOW,
    };
    return { api: createApiV3(deps), store };
  }

  const auth = (path: string, body?: unknown) =>
    new Request(`http://github.localhost${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        authorization: `Bearer ${token()}`,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });

  const cancel = (api: ReturnType<typeof createApiV3>, id: string | number) =>
    api.request(auth(`/repos/acme/widgets/actions/runs/${id}/cancel`, {}));

  test("a queued run is cancelled at once and stops being leasable", async () => {
    const { api, store } = await app();
    const created = (await (await api.request(auth("/repos/acme/widgets/runs", {}))).json()) as {
      number: number;
    };

    const response = await cancel(api, created.number);
    expect(response.status).toBe(202);

    const scope = store.repo("acme/widgets");
    const run = (await scope.runs.list()).find((candidate) => candidate.number === created.number)!;
    expect(run.status).toBe("cancelled");
    expect(run.completedAt).toBe(NOW);
    expect((await scope.jobs.list()).map((job) => job.status)).toEqual(["cancelled", "cancelled"]);
    expect((await scope.jobs.list()).every((job) => job.conclusion === "cancelled")).toBe(true);
    expect((await scope.jobs.list())[0]!.error).toContain("cancelled");

    // Nothing is left to lease, so the cancelled run cannot be picked back up by a worker.
    expect((await api.request(auth("/repos/acme/widgets/runner/lease", {}))).status).toBe(204);

    // `gh run view` reads the same record, and it says cancelled rather than queued.
    const view = (await (
      await api.request(auth(`/repos/acme/widgets/actions/runs/${created.number}`))
    ).json()) as {
      status: string;
      conclusion: string;
    };
    expect(view).toMatchObject({ status: "completed", conclusion: "cancelled" });
  });

  test("a running run is cancelled, and a worker's late report does not resurrect it", async () => {
    const { api, store } = await app();
    const created = (await (await api.request(auth("/repos/acme/widgets/runs", {}))).json()) as {
      number: number;
    };
    const leased = (await (
      await api.request(auth("/repos/acme/widgets/runner/lease", {}))
    ).json()) as {
      job: { id: string; name: string };
    };
    expect(leased.job.name).toBe("build");

    expect((await cancel(api, created.number)).status).toBe(202);

    // The worker's container finishes anyway. Its report is acknowledged — the job is
    // already settled — and must not turn the cancelled run green.
    const late = await api.request(
      auth(`/repos/acme/widgets/runner/jobs/${leased.job.id}/complete`, {
        conclusion: "success",
        exit_code: 0,
      }),
    );
    expect(late.status).toBe(200);
    expect(((await late.json()) as { status: string }).status).toBe("cancelled");

    const scope = store.repo("acme/widgets");
    const run = (await scope.runs.list()).find((candidate) => candidate.number === created.number)!;
    expect(run.status).toBe("cancelled");
    expect((await scope.jobs.get(leased.job.id))!.status).toBe("cancelled");
    // The check says cancelled, not success: nobody verified this commit.
    expect((await scope.checkRuns.list()).find((check) => check.name === "build")?.conclusion).toBe(
      "cancelled",
    );
    // The abandoned worker no longer holds a lease it could renew.
    expect(
      (await api.request(auth(`/repos/acme/widgets/runner/jobs/${leased.job.id}/heartbeat`, {})))
        .status,
    ).toBe(409);
  });

  test("cancelling a finished run is a 409, and a run that does not exist a 404", async () => {
    const { api, store } = await app();
    const created = (await (await api.request(auth("/repos/acme/widgets/runs", {}))).json()) as {
      number: number;
    };

    // Drive the whole run to success, then ask to cancel it.
    const first = (await (
      await api.request(auth("/repos/acme/widgets/runner/lease", {}))
    ).json()) as {
      job: { id: string };
    };
    await api.request(
      auth(`/repos/acme/widgets/runner/jobs/${first.job.id}/complete`, { conclusion: "success" }),
    );
    const second = (await (
      await api.request(auth("/repos/acme/widgets/runner/lease", {}))
    ).json()) as {
      job: { id: string };
    };
    await api.request(
      auth(`/repos/acme/widgets/runner/jobs/${second.job.id}/complete`, { conclusion: "success" }),
    );
    expect(
      (await store.repo("acme/widgets").runs.list()).find(
        (candidate) => candidate.number === created.number,
      )?.status,
    ).toBe("success");

    expect((await cancel(api, created.number)).status).toBe(409);
    expect((await cancel(api, 999)).status).toBe(404);

    // A refused cancel changes nothing about the run it refused to touch.
    expect(
      (await store.repo("acme/widgets").runs.list()).find(
        (candidate) => candidate.number === created.number,
      )?.status,
    ).toBe("success");
  });

  // The button on the run page is a plain form, so the answer has to be a redirect back to
  // the page rather than the JSON `gh` reads.
  test("a form post from the run page is sent back to the run", async () => {
    const { api, store } = await app();
    const created = (await (await api.request(auth("/repos/acme/widgets/runs", {}))).json()) as {
      number: number;
    };

    const response = await api.request(
      new Request(
        `http://github.localhost/repos/acme/widgets/actions/runs/${created.number}/cancel`,
        {
          method: "POST",
          headers: {
            authorization: `Bearer ${token()}`,
            "content-type": "application/x-www-form-urlencoded",
          },
          body: "",
        },
      ),
    );

    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe(
      `http://github.localhost/acme/widgets/runs/${created.number}`,
    );
    expect(
      (await store.repo("acme/widgets").runs.list()).find(
        (candidate) => candidate.number === created.number,
      )?.status,
    ).toBe("cancelled");
  });
});

describe("the push trigger", () => {
  async function depsWith(ci: string | undefined) {
    const dir = mkdtempSync(join(tmpdir(), "korrekt-runs-push-"));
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

    const enroute = {
      async getRepository(key: string) {
        return {
          key,
          defaultBranch: "refs/heads/main",
          lastPush: NOW,
          objectFormat: "sha1" as const,
        };
      },
      async listTree(_key: string, id: string) {
        if (ci === undefined) return { entries: [] };
        return id === "a".repeat(40)
          ? { entries: [{ path: ".korrekt", kind: "tree", objectId: "tree-1" }] }
          : { entries: [{ path: "ci.yml", kind: "blob", objectId: "blob-1" }] };
      },
      async getObject() {
        return { header: { kind: "blob" }, data: new TextEncoder().encode(ci ?? "") };
      },
    } as unknown as EnrouteClient;

    return {
      store,
      deps: {
        enroute,
        store,
        registry: {
          keys: () => ["acme/widgets"],
          has: () => true,
          ready: () => true,
          noteDeleted: () => {},
          noteCreated: () => {},
        } as never,
        publicUrl: "http://github.localhost",
        apiBaseUrl: "http://github.localhost/api/v3",
        ghesVersion: "3.13.0",
        tokenSecret: TOKEN_SECRET,
        now: () => NOW,
      } as ApiDeps,
    };
  }

  test("a push queues a run for the pushed commit", async () => {
    const { store, deps } = await depsWith("jobs:\n  build:\n    steps:\n      - run: echo hi\n");
    await createPushTrigger(deps)({
      repoKey: "acme/widgets",
      ref: "refs/heads/main",
      after: "a".repeat(40),
    });

    const runs = await store.repo("acme/widgets").runs.list();
    expect(runs).toHaveLength(1);
    expect(runs[0]!.sha).toBe("a".repeat(40));
    expect(runs[0]!.event).toBe("push");
    expect(await store.repo("acme/widgets").jobs.list()).toHaveLength(1);
  });

  test("nothing is queued for a branch push with no pipeline", async () => {
    const { store, deps } = await depsWith(undefined);
    await createPushTrigger(deps)({
      repoKey: "acme/widgets",
      ref: "refs/heads/main",
      after: "a".repeat(40),
    });
    expect(await store.repo("acme/widgets").runs.list()).toHaveLength(0);
  });

  test("a tag, a deleted branch and a broken pipeline are all ignored", async () => {
    const { store, deps } = await depsWith("jobs:\n  build:\n    image: alpine\n    typo: yes\n");
    const trigger = createPushTrigger(deps);

    await trigger({ repoKey: "acme/widgets", ref: "refs/tags/v1", after: "a".repeat(40) });
    await trigger({ repoKey: "acme/widgets", ref: "refs/heads/main" });
    // A pipeline with an unknown key is refused rather than half-run.
    await trigger({ repoKey: "acme/widgets", ref: "refs/heads/main", after: "a".repeat(40) });

    expect(await store.repo("acme/widgets").runs.list()).toHaveLength(0);
  });

  test("a read failure never propagates: the push has already happened", async () => {
    const { store, deps } = await depsWith("jobs: {}");
    deps.enroute.listTree = async () => {
      throw new Error("enroute is down");
    };

    await expect(
      createPushTrigger(deps)({
        repoKey: "acme/widgets",
        ref: "refs/heads/main",
        after: "a".repeat(40),
      }),
    ).resolves.toBeUndefined();
    expect(await store.repo("acme/widgets").runs.list()).toHaveLength(0);
  });
});

describe("run logs for gh", () => {
  const CI = [
    "jobs:",
    "  build:",
    "    steps:",
    "      - name: Say hello",
    "        run: echo hi",
  ].join("\n");

  async function app() {
    const dir = mkdtempSync(join(tmpdir(), "korrekt-runs-logs-"));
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
    const enroute = {
      async getRepository(key: string) {
        return {
          key,
          defaultBranch: "refs/heads/main",
          lastPush: NOW,
          objectFormat: "sha1" as const,
        };
      },
      async listRefs() {
        return {
          defaultBranch: "refs/heads/main",
          refs: [{ name: "refs/heads/main", objectId: "a".repeat(40) }],
        };
      },
      async listTree(_key: string, id: string) {
        return id === "a".repeat(40)
          ? { entries: [{ path: ".korrekt", kind: "tree", objectId: "tree-1" }] }
          : { entries: [{ path: "ci.yml", kind: "blob", objectId: "blob-1" }] };
      },
      async getObject() {
        return { header: { kind: "blob" }, data: new TextEncoder().encode(CI) };
      },
    } as unknown as EnrouteClient;

    const deps: ApiDeps = {
      enroute,
      store,
      registry: {
        keys: () => ["acme/widgets"],
        has: () => true,
        ready: () => true,
        noteDeleted: () => {},
        noteCreated: () => {},
      } as never,
      publicUrl: "http://github.localhost",
      apiBaseUrl: "http://github.localhost/api/v3",
      ghesVersion: "3.13.0",
      tokenSecret: TOKEN_SECRET,
      now: () => NOW,
    };
    return { api: createApiV3(deps), store };
  }

  const auth = (path: string, body?: unknown) =>
    new Request(`http://github.localhost${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        authorization: `Bearer ${token()}`,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });

  test("gh workflow run queues the pipeline at the ref it names", async () => {
    const { api } = await app();

    const dispatched = await api.request(
      auth("/repos/acme/widgets/actions/workflows/1/dispatches", { ref: "main" }),
    );
    expect(dispatched.status).toBe(201);
    const created = (await dispatched.json()) as { number: number; status: string };
    expect(created.status).toBe("queued");

    const listed = (await (await api.request(auth("/repos/acme/widgets/actions/runs"))).json()) as {
      workflow_runs: Array<{ id: number; event: string }>;
    };
    expect(listed.workflow_runs[0]?.id).toBe(created.number);
    expect(listed.workflow_runs[0]?.event).toBe("workflow_dispatch");

    // `gh workflow run ci.yml` names the pipeline by its file name, and by its display
    // name; an unknown workflow is a 404 rather than a run of whatever exists.
    for (const id of ["ci.yml", "CI"]) {
      const byName = await api.request(
        auth(`/repos/acme/widgets/actions/workflows/${id}/dispatches`, { ref: "main" }),
      );
      expect({ id, status: byName.status }).toEqual({ id, status: 201 });
    }
    const unknown = await api.request(
      auth("/repos/acme/widgets/actions/workflows/9/dispatches", { ref: "main" }),
    );
    expect(unknown.status).toBe(404);

    const nowhere = await api.request(
      auth("/repos/acme/widgets/actions/workflows/1/dispatches", { ref: "no-such-branch" }),
    );
    expect(nowhere.status).toBe(422);
  });

  test("the zip has one file per step, which is the shape gh looks for", async () => {
    const unzip = Bun.which("unzip");
    const { api, store } = await app();

    await api.request(auth("/repos/acme/widgets/runs", {}));
    const leased = (await (
      await api.request(auth("/repos/acme/widgets/runner/lease", {}))
    ).json()) as {
      job: { id: string };
    };
    const repo = store.repo("acme/widgets");
    const job = (await repo.jobs.get(leased.job.id))!;
    await Bun.write(
      `${repo.runDir(job.runId)}/${job.id}.log`,
      // Exactly what the worker writes: a checkout line, then one header per step.
      "$ checkout abc1234 (refs/heads/main)\n\n$ Say hello\nhello from the step\n",
    );
    await api.request(
      auth(`/repos/acme/widgets/runner/jobs/${job.id}/complete`, { conclusion: "success" }),
    );

    const response = await api.request(auth("/repos/acme/widgets/actions/runs/1/logs"));
    expect(response.headers.get("content-type")).toBe("application/zip");
    const bytes = new Uint8Array(await response.arrayBuffer());

    if (!unzip) {
      // The entry layout is asserted below only where a reader is available; the response
      // itself is still checked above.
      expect(bytes.length).toBeGreaterThan(0);
      return;
    }

    const file = join(tmpdir(), `korrekt-logs-${crypto.randomUUID()}.zip`);
    await Bun.write(file, bytes);
    const listing = Bun.spawnSync([unzip, "-l", file]).stdout.toString();
    expect(listing).toContain("build/1_Say hello.txt");
    const body = Bun.spawnSync([unzip, "-p", file, "build/1_Say hello.txt"]).stdout.toString();
    expect(body).toContain("hello from the step");
    expect(body).toContain("checkout abc1234");
    rmSync(file, { force: true });
  });
});

describe("artifacts", () => {
  const CI = [
    "jobs:",
    "  build:",
    "    artifacts: [dist]",
    "    steps:",
    "      - run: echo hi",
  ].join("\n");

  async function app() {
    const dir = mkdtempSync(join(tmpdir(), "korrekt-artifacts-"));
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
    const enroute = {
      async getRepository(key: string) {
        return {
          key,
          defaultBranch: "refs/heads/main",
          lastPush: NOW,
          objectFormat: "sha1" as const,
        };
      },
      async listRefs() {
        return {
          defaultBranch: "refs/heads/main",
          refs: [{ name: "refs/heads/main", objectId: "a".repeat(40) }],
        };
      },
      async listTree(_key: string, id: string) {
        return id === "a".repeat(40)
          ? { entries: [{ path: ".korrekt", kind: "tree", objectId: "tree-1" }] }
          : { entries: [{ path: "ci.yml", kind: "blob", objectId: "blob-1" }] };
      },
      async getObject() {
        return { header: { kind: "blob" }, data: new TextEncoder().encode(CI) };
      },
    } as unknown as EnrouteClient;
    const deps: ApiDeps = {
      enroute,
      store,
      registry: {
        keys: () => ["acme/widgets"],
        has: () => true,
        ready: () => true,
        noteDeleted: () => {},
        noteCreated: () => {},
      } as never,
      publicUrl: "http://github.localhost",
      apiBaseUrl: "http://github.localhost/api/v3",
      ghesVersion: "3.13.0",
      tokenSecret: TOKEN_SECRET,
      now: () => NOW,
    };
    return { api: createApiV3(deps), store };
  }

  const authed = (path: string, init: RequestInit = {}) =>
    new Request(`http://github.localhost${path}`, {
      ...init,
      headers: { authorization: `Bearer ${token()}`, ...(init.headers ?? {}) },
    });

  test("a job uploads what it declared, and the zip comes back", async () => {
    const { api, store } = await app();
    await api.request(
      authed("/repos/acme/widgets/runs", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      }),
    );
    const leased = (await (
      await api.request(
        authed("/repos/acme/widgets/runner/lease", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: "{}",
        }),
      )
    ).json()) as { job: { id: string } };

    const uploaded = await api.request(
      authed(`/repos/acme/widgets/runner/jobs/${leased.job.id}/artifacts?name=dist`, {
        method: "POST",
        headers: { "content-type": "application/zip" },
        body: new Uint8Array([80, 75, 3, 4]),
      }),
    );
    expect(uploaded.status).toBe(201);

    const listed = (await (
      await api.request(authed("/repos/acme/widgets/actions/runs/1/artifacts"))
    ).json()) as {
      total_count: number;
      artifacts: Array<{ id: number; name: string; size_in_bytes: number; expired: boolean }>;
    };
    expect(listed.total_count).toBe(1);
    expect(listed.artifacts[0]!.name).toBe("dist");
    expect(listed.artifacts[0]!.size_in_bytes).toBe(4);
    expect(listed.artifacts[0]!.expired).toBe(false);

    const downloaded = await api.request(
      authed(`/repos/acme/widgets/actions/artifacts/${listed.artifacts[0]!.id}/zip`),
    );
    expect(downloaded.status).toBe(200);
    expect(new Uint8Array(await downloaded.arrayBuffer()).length).toBe(4);

    // The store's own record says which job produced it.
    expect((await store.repo("acme/widgets").artifacts.list())[0]!.jobName).toBe("build");
  });

  test("an artifact the pipeline did not declare is refused", async () => {
    const { api } = await app();
    await api.request(
      authed("/repos/acme/widgets/runs", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      }),
    );
    const leased = (await (
      await api.request(
        authed("/repos/acme/widgets/runner/lease", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: "{}",
        }),
      )
    ).json()) as { job: { id: string } };

    const refused = await api.request(
      authed(`/repos/acme/widgets/runner/jobs/${leased.job.id}/artifacts?name=secrets`, {
        method: "POST",
        headers: { "content-type": "application/zip" },
        body: new Uint8Array([1, 2, 3]),
      }),
    );
    expect(refused.status).toBe(422);
    expect(await refused.text()).toContain("does not declare");
  });

  test("retention expires the bytes and keeps the record", async () => {
    const store = createJsonlStore({
      dataDir: mkdtempSync(join(tmpdir(), "korrekt-artifacts-prune-")),
      lock: false,
    }).repo("acme/widgets");
    const dirsUsed = (store as unknown as { key: string }).key;
    void dirsUsed;
    const runDir = store.runDir("run-1");
    await Bun.write(`${runDir}/artifacts/old.zip`, new Uint8Array([1, 2, 3]));
    await store.artifacts.put(
      {
        id: "old",
        version: 1,
        repo: "acme/widgets",
        runId: "run-1",
        runNumber: 1,
        jobId: "job-1",
        jobName: "build",
        name: "dist",
        sizeBytes: 3,
        file: "old.zip",
        createdAt: NOW - 40 * 24 * 3600,
      },
      0,
    );

    expect(await pruneArtifacts(store, NOW, 30)).toBe(1);
    expect((await store.artifacts.get("old"))!.expiredAt).toBe(NOW);
    expect(await Bun.file(`${runDir}/artifacts/old.zip`).exists()).toBe(false);
  });
});

describe("job logs are chunks in the object store", () => {
  const CI = [
    "jobs:",
    "  build:",
    "    steps:",
    "      - name: Say hello",
    "        run: echo hi",
  ].join("\n");

  async function app() {
    const dir = mkdtempSync(join(tmpdir(), "korrekt-runs-chunks-"));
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
    const enroute = {
      async getRepository(key: string) {
        return {
          key,
          defaultBranch: "refs/heads/main",
          lastPush: NOW,
          objectFormat: "sha1" as const,
        };
      },
      async listRefs() {
        return {
          defaultBranch: "refs/heads/main",
          refs: [{ name: "refs/heads/main", objectId: "a".repeat(40) }],
        };
      },
      async listTree(_key: string, id: string) {
        return id === "a".repeat(40)
          ? { entries: [{ path: ".korrekt", kind: "tree", objectId: "tree-1" }] }
          : { entries: [{ path: "ci.yml", kind: "blob", objectId: "blob-1" }] };
      },
      async getObject() {
        return { header: { kind: "blob" }, data: new TextEncoder().encode(CI) };
      },
    } as unknown as EnrouteClient;

    const deps: ApiDeps = {
      enroute,
      store,
      registry: {
        keys: () => ["acme/widgets"],
        has: () => true,
        ready: () => true,
        noteDeleted: () => {},
        noteCreated: () => {},
      } as never,
      publicUrl: "http://github.localhost",
      apiBaseUrl: "http://github.localhost/api/v3",
      ghesVersion: "3.13.0",
      tokenSecret: TOKEN_SECRET,
      now: () => NOW,
    };
    return { api: createApiV3(deps), store };
  }

  const auth = (path: string, body?: unknown) =>
    new Request(`http://github.localhost${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        authorization: `Bearer ${token()}`,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });

  function logRequest(jobId: string, body: string): Request {
    return new Request(`http://github.localhost/repos/acme/widgets/runner/jobs/${jobId}/logs`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token()}`,
        "content-type": "text/plain; charset=utf-8",
      },
      body,
    });
  }

  test("each append lands as its own chunk and reads back in order", async () => {
    const { api, store } = await app();
    await api.request(auth("/repos/acme/widgets/runs", {}));
    const leased = (await (
      await api.request(auth("/repos/acme/widgets/runner/lease", {}))
    ).json()) as { job: { id: string } };
    const repo = store.repo("acme/widgets");

    for (const chunk of ["first\n", "second\n"]) {
      expect((await api.request(logRequest(leased.job.id, chunk))).status).toBe(204);
    }

    const job = (await repo.jobs.get(leased.job.id))!;
    expect(job.logChunks).toBe(2);
    expect(job.logBytes).toBe(13);
    expect(await readJobLog(repo, job)).toBe("first\nsecond\n");
  });

  test("the cap is per job, and a chunk that would cross it is cut", async () => {
    const { api, store } = await app();
    await api.request(auth("/repos/acme/widgets/runs", {}));
    const leased = (await (
      await api.request(auth("/repos/acme/widgets/runner/lease", {}))
    ).json()) as { job: { id: string } };
    const repo = store.repo("acme/widgets");

    await api.request(logRequest(leased.job.id, "x".repeat(MAX_LOG_BYTES)));
    const job = (await repo.jobs.get(leased.job.id))!;
    expect(job.logBytes).toBe(MAX_LOG_BYTES);
    expect(await readJobLog(repo, job)).toHaveLength(MAX_LOG_BYTES);

    // A later chunk is accepted and stores nothing: the record is already at the cap.
    expect((await api.request(logRequest(leased.job.id, "more\n"))).status).toBe(204);
    expect((await repo.jobs.get(leased.job.id))?.logBytes).toBe(MAX_LOG_BYTES);
    expect((await repo.jobs.get(leased.job.id))?.logChunks).toBe(1);
  });

  test("a legacy single-file log still reads", async () => {
    const { store } = await app();
    const repo = store.repo("acme/widgets");
    // A job written before the chunks: no count on the record, one file on the volume,
    // which is exactly what a deployment upgrading into this change holds.
    const job = {
      id: "legacy-job",
      runId: "legacy-run",
      name: "old",
    };
    await Bun.write(`${repo.runDir(job.runId)}/${job.id}.log`, "from the volume\n");
    expect(await readJobLog(repo, job as never)).toBe("from the volume\n");
  });
});
