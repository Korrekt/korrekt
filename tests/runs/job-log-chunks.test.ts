import { describe, expect, test } from "bun:test";

import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MAX_LOG_BYTES, readJobLog } from "../../src/ci/logs";
import { createApiV3 } from "../../src/api/v3";
import type { ApiDeps } from "../../src/api/v3/helpers";
import type { EnrouteClient } from "../../src/enroute/api/client";
import { createJsonlStore } from "../../src/store/store";
import { NOW, TOKEN_SECRET, dirs, token } from "./fixtures";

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
