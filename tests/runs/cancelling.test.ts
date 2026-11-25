import { describe, expect, test } from "bun:test";

import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApiV3 } from "../../src/api/v3";
import type { ApiDeps } from "../../src/api/v3/helpers";
import type { EnrouteClient } from "../../src/enroute/api/client";
import { createJsonlStore } from "../../src/store/store";
import { NOW, SHA, TOKEN_SECRET, dirs, token } from "./fixtures";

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
