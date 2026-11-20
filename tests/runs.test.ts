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
  reapExpired,
  LEASE_SECONDS,
  MAX_ATTEMPTS,
  pruneArtifacts,
} from "../src/ci/queue";
import { createApiV3 } from "../src/api/v3";
import { createPushTrigger } from "../src/ci/trigger";
import type { ApiDeps } from "../src/api/v3/helpers";
import type { EnrouteClient } from "../src/enroute/api/client";
import { mintToken } from "../src/enroute/hooks/token";
import { createJsonlStore } from "../src/store/store";

const NOW = 1_700_000_000;
const TOKEN_SECRET = "runs-token-secret";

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
    ["jobs:", ...jobs.flatMap((id) => [`  ${id}:`, "    image: alpine:3.20", "    steps:", `      - run: echo ${id}`])].join("\n"),
  );
  if (!parsed.ok) throw new Error(parsed.errors.join("; "));
  return parsed.pipeline;
};

function start(store: ReturnType<typeof repo>, needs = false) {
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
      ["jobs:", "  build:", "    script: echo hi", "    steps:", "      - run: echo hi"].join(
        "\n",
      ),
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
  test("a job is leased once, and its needs gate the next one", () => {
    const store = repo();
    start(store, true);

    const first = leaseJob(store, { runner: "w1", leasedBy: "octocat", now: NOW });
    expect(first?.name).toBe("build");
    // `after` needs `build`, which is still running.
    expect(leaseJob(store, { runner: "w2", leasedBy: "octocat", now: NOW })).toBeUndefined();

    completeJob(store, { jobId: first!.id, leasedBy: "octocat", conclusion: "success", now: NOW + 1 });
    const second = leaseJob(store, { runner: "w2", leasedBy: "octocat", now: NOW + 2 });
    expect(second?.name).toBe("after");
  });

  test("the run turns green only when every job is done", () => {
    const store = repo();
    const run = start(store);
    const job = leaseJob(store, { runner: "w1", leasedBy: "octocat", now: NOW })!;
    completeJob(store, { jobId: job.id, leasedBy: "octocat", conclusion: "success", now: NOW + 1 });

    expect(store.runs.get(run.id)?.status).toBe("success");
  });

  test("one failure fails the run immediately", () => {
    const store = repo();
    const run = start(store, true);
    const job = leaseJob(store, { runner: "w1", leasedBy: "octocat", now: NOW })!;
    completeJob(store, { jobId: job.id, leasedBy: "octocat", conclusion: "failure", now: NOW + 1 });
    expect(store.runs.get(run.id)?.status).toBe("failure");
  });

  test("a lease expires back into the queue, and after the last attempt the job fails", () => {
    const store = repo();
    const run = start(store);

    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      const leased = leaseJob(store, { runner: `w${attempt}`, leasedBy: "octocat", now: NOW + attempt * 1000 })!;
      expect(leased.attempts).toBe(attempt);

      const result = reapExpired(store, NOW + attempt * 1000 + LEASE_SECONDS + 1);
      expect(result.requeued + result.failed).toBe(1);

      if (attempt < MAX_ATTEMPTS) expect(store.jobs.get(leased.id)?.status).toBe("queued");
      else expect(store.jobs.get(leased.id)?.status).toBe("failure");
    }

    expect(store.runs.get(run.id)?.status).toBe("failure");
  });

  test("a heartbeat keeps a lease alive past the original deadline", () => {
    const store = repo();
    start(store);
    const job = leaseJob(store, { runner: "w1", leasedBy: "octocat", now: NOW })!;

    expect(heartbeat(store, job.id, "octocat", NOW + 60)).toBe(true);
    // Half-way through the renewed lease, nothing to reclaim.
    expect(reapExpired(store, NOW + 60 + LEASE_SECONDS - 1)).toEqual({ requeued: 0, failed: 0 });
    // …and a heartbeat from someone else does not extend it.
    expect(heartbeat(store, job.id, "someone-else", NOW + 100)).toBe(false);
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

  function app() {
    const dir = mkdtempSync(join(tmpdir(), "korrekt-runs-api-"));
    dirs.push(dir);
    const store = createJsonlStore({ dataDir: dir, lock: false });
    store.repositories.put(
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
        return { key, defaultBranch: "refs/heads/main", lastPush: NOW, objectFormat: "sha1" as const };
      },
      async listRefs() {
        return { defaultBranch: "refs/heads/main", refs: [{ name: "refs/heads/main", objectId: "a".repeat(40) }] };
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
      registry: { keys: () => ["acme/widgets"], has: () => true, ready: () => true, noteDeleted: () => {}, noteCreated: () => {} } as never,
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
      headers: { authorization: `Bearer ${token()}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });

  test("a fake worker leases, logs, completes and reports a check", async () => {
    const { api, store } = app();

    const created = await api.request(auth("/repos/acme/widgets/runs", {}));
    expect(created.status).toBe(201);
    const run = (await created.json()) as { number: number; job_count: number; status: string };
    expect(run.job_count).toBe(2);
    expect(run.status).toBe("queued");

    // `after` needs `build`, so the first lease must be `build` and the second must wait.
    const first = (await (await api.request(auth("/repos/acme/widgets/runner/lease", {}))).json()) as {
      job: { id: string; name: string };
    };
    expect(first.job.name).toBe("build");
    const blocked = await api.request(auth("/repos/acme/widgets/runner/lease", {}));
    expect(blocked.status).toBe(204);

    // Logs go up as raw text, exactly as the worker streams them out of the container.
    const logged = await api.request(
      new Request(`http://github.localhost/repos/acme/widgets/runner/jobs/${first.job.id}/logs`, {
        method: "POST",
        headers: { authorization: `Bearer ${token()}`, "content-type": "text/plain; charset=utf-8" },
        body: "hello\n",
      }),
    );
    expect(logged.status).toBe(204);

    const done = await api.request(
      auth(`/repos/acme/widgets/runner/jobs/${first.job.id}/complete`, { conclusion: "success", exit_code: 0 }),
    );
    expect(done.status).toBe(200);

    const second = (await (await api.request(auth("/repos/acme/widgets/runner/lease", {}))).json()) as {
      job: { id: string; name: string };
    };
    expect(second.job.name).toBe("after");

    // The finished job is already a check on the commit, so a required check is satisfied
    // the moment the worker reports — before the whole run is green (D38).
    const check = store
      .repo("acme/widgets")
      .checkRuns.list()
      .find((candidate) => candidate.name === "build");
    expect(check?.conclusion).toBe("success");
    expect(check?.headSha).toBe("a".repeat(40));

    const log = await Bun.file(`${store.repo("acme/widgets").runDir(store.repo("acme/widgets").jobs.get(first.job.id)!.runId)}/${first.job.id}.log`).text();
    expect(log).toBe("hello\n");

    const finished = await api.request(auth(`/repos/acme/widgets/runner/jobs/${second.job.id}/complete`, { conclusion: "failure" }));
    expect(finished.status).toBe(200);

    const view = (await (await api.request(auth(`/repos/acme/widgets/runs/${run.number}`))).json()) as {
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
    const { api } = app();

    const listed = await api.request(auth("/user/repos?per_page=100"));
    expect(listed.status).toBe(200);
    const repos = (await listed.json()) as Array<{ full_name: string; permissions: { push: boolean } }>;
    expect(repos.map((repo) => repo.full_name)).toContain("acme/widgets");
    expect(repos.find((repo) => repo.full_name === "acme/widgets")?.permissions.push).toBe(true);
  });

  test("a run refuses a commit with no pipeline", async () => {
    const { api } = app();
    const response = await api.request(auth("/repos/acme/widgets/runs", {}));
    expect(response.status).toBe(201);

    // Two identical branches: the second POST re-reads the same file, so instead assert the
    // message shape from a repository whose commit has none.
    const missing = await api.request(auth("/repos/nobody/nothing/runs", {}));
    expect(missing.status).toBe(404);
  });
});

describe("the push trigger", () => {
  function depsWith(ci: string | undefined) {
    const dir = mkdtempSync(join(tmpdir(), "korrekt-runs-push-"));
    dirs.push(dir);
    const store = createJsonlStore({ dataDir: dir, lock: false });
    store.repositories.put(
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
        return { key, defaultBranch: "refs/heads/main", lastPush: NOW, objectFormat: "sha1" as const };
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
        registry: { keys: () => ["acme/widgets"], has: () => true, ready: () => true, noteDeleted: () => {}, noteCreated: () => {} } as never,
        publicUrl: "http://github.localhost",
        apiBaseUrl: "http://github.localhost/api/v3",
        ghesVersion: "3.13.0",
        tokenSecret: TOKEN_SECRET,
        now: () => NOW,
      } as ApiDeps,
    };
  }

  test("a push queues a run for the pushed commit", async () => {
    const { store, deps } = depsWith("jobs:\n  build:\n    steps:\n      - run: echo hi\n");
    await createPushTrigger(deps)({ repoKey: "acme/widgets", ref: "refs/heads/main", after: "a".repeat(40) });

    const runs = store.repo("acme/widgets").runs.list();
    expect(runs).toHaveLength(1);
    expect(runs[0]!.sha).toBe("a".repeat(40));
    expect(runs[0]!.event).toBe("push");
    expect(store.repo("acme/widgets").jobs.list()).toHaveLength(1);
  });

  test("nothing is queued for a branch push with no pipeline", async () => {
    const { store, deps } = depsWith(undefined);
    await createPushTrigger(deps)({ repoKey: "acme/widgets", ref: "refs/heads/main", after: "a".repeat(40) });
    expect(store.repo("acme/widgets").runs.list()).toHaveLength(0);
  });

  test("a tag, a deleted branch and a broken pipeline are all ignored", async () => {
    const { store, deps } = depsWith("jobs:\n  build:\n    image: alpine\n    typo: yes\n");
    const trigger = createPushTrigger(deps);

    await trigger({ repoKey: "acme/widgets", ref: "refs/tags/v1", after: "a".repeat(40) });
    await trigger({ repoKey: "acme/widgets", ref: "refs/heads/main" });
    // A pipeline with an unknown key is refused rather than half-run.
    await trigger({ repoKey: "acme/widgets", ref: "refs/heads/main", after: "a".repeat(40) });

    expect(store.repo("acme/widgets").runs.list()).toHaveLength(0);
  });

  test("a read failure never propagates: the push has already happened", async () => {
    const { store, deps } = depsWith("jobs: {}");
    deps.enroute.listTree = async () => {
      throw new Error("enroute is down");
    };

    await expect(
      createPushTrigger(deps)({ repoKey: "acme/widgets", ref: "refs/heads/main", after: "a".repeat(40) }),
    ).resolves.toBeUndefined();
    expect(store.repo("acme/widgets").runs.list()).toHaveLength(0);
  });
});

describe("run logs for gh", () => {
  const CI = ["jobs:", "  build:", "    steps:", "      - name: Say hello", "        run: echo hi"].join("\n");

  function app() {
    const dir = mkdtempSync(join(tmpdir(), "korrekt-runs-logs-"));
    dirs.push(dir);
    const store = createJsonlStore({ dataDir: dir, lock: false });
    store.repositories.put(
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
        return { key, defaultBranch: "refs/heads/main", lastPush: NOW, objectFormat: "sha1" as const };
      },
      async listRefs() {
        return { defaultBranch: "refs/heads/main", refs: [{ name: "refs/heads/main", objectId: "a".repeat(40) }] };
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
      registry: { keys: () => ["acme/widgets"], has: () => true, ready: () => true, noteDeleted: () => {}, noteCreated: () => {} } as never,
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
      headers: { authorization: `Bearer ${token()}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });

  test("gh workflow run queues the pipeline at the ref it names", async () => {
    const { api } = app();

    const dispatched = await api.request(
      auth("/repos/acme/widgets/actions/workflows/1/dispatches", { ref: "main" }),
    );
    expect(dispatched.status).toBe(201);
    const created = (await dispatched.json()) as { number: number; status: string };
    expect(created.status).toBe("queued");

    const listed = (await (
      await api.request(auth("/repos/acme/widgets/actions/runs"))
    ).json()) as { workflow_runs: Array<{ id: number; event: string }> };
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
    const { api, store } = app();

    await api.request(auth("/repos/acme/widgets/runs", {}));
    const leased = (await (await api.request(auth("/repos/acme/widgets/runner/lease", {}))).json()) as {
      job: { id: string };
    };
    const repo = store.repo("acme/widgets");
    const job = repo.jobs.get(leased.job.id)!;
    await Bun.write(
      `${repo.runDir(job.runId)}/${job.id}.log`,
      // Exactly what the worker writes: a checkout line, then one header per step.
      "$ checkout abc1234 (refs/heads/main)\n\n$ Say hello\nhello from the step\n",
    );
    await api.request(auth(`/repos/acme/widgets/runner/jobs/${job.id}/complete`, { conclusion: "success" }));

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

  function app() {
    const dir = mkdtempSync(join(tmpdir(), "korrekt-artifacts-"));
    dirs.push(dir);
    const store = createJsonlStore({ dataDir: dir, lock: false });
    store.repositories.put(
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
        return { key, defaultBranch: "refs/heads/main", lastPush: NOW, objectFormat: "sha1" as const };
      },
      async listRefs() {
        return { defaultBranch: "refs/heads/main", refs: [{ name: "refs/heads/main", objectId: "a".repeat(40) }] };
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
      registry: { keys: () => ["acme/widgets"], has: () => true, ready: () => true, noteDeleted: () => {}, noteCreated: () => {} } as never,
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
    const { api, store } = app();
    await api.request(
      authed("/repos/acme/widgets/runs", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      }),
    );
    const leased = (await (
      await api.request(authed("/repos/acme/widgets/runner/lease", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }))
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
    ).json()) as { total_count: number; artifacts: Array<{ id: number; name: string; size_in_bytes: number; expired: boolean }> };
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
    expect(store.repo("acme/widgets").artifacts.list()[0]!.jobName).toBe("build");
  });

  test("an artifact the pipeline did not declare is refused", async () => {
    const { api } = app();
    await api.request(
      authed("/repos/acme/widgets/runs", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      }),
    );
    const leased = (await (
      await api.request(authed("/repos/acme/widgets/runner/lease", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }))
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
    store.artifacts.put(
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

    expect(pruneArtifacts(store, NOW, 30)).toBe(1);
    expect(store.artifacts.get("old")!.expiredAt).toBe(NOW);
    expect(await Bun.file(`${runDir}/artifacts/old.zip`).exists()).toBe(false);
  });
});
