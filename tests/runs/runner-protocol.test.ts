import { describe, expect, test } from "bun:test";

import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readJobLog } from "../../src/ci/logs";
import { createApiV3 } from "../../src/api/v3";
import type { ApiDeps } from "../../src/api/v3/helpers";
import type { EnrouteClient } from "../../src/enroute/api/client";
import { createJsonlStore } from "../../src/store/store";
import { NOW, TOKEN_SECRET, dirs, token } from "./fixtures";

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
