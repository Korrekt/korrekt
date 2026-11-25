import { describe, expect, test } from "bun:test";

import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pruneArtifacts } from "../../src/ci/queue";
import { createApiV3 } from "../../src/api/v3";
import type { ApiDeps } from "../../src/api/v3/helpers";
import type { EnrouteClient } from "../../src/enroute/api/client";
import { createJsonlStore } from "../../src/store/store";
import { NOW, TOKEN_SECRET, dirs, token } from "./fixtures";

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
