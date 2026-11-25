import { describe, expect, test } from "bun:test";

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApiV3 } from "../../src/api/v3";
import type { ApiDeps } from "../../src/api/v3/helpers";
import type { EnrouteClient } from "../../src/enroute/api/client";
import { createJsonlStore } from "../../src/store/store";
import { NOW, TOKEN_SECRET, dirs, token } from "./fixtures";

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
