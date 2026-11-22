import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createApiV3 } from "../src/api/v3";
import { createRun, RETENTION_DEFAULTS, runRetention, type RetentionPolicy } from "../src/ci/queue";
import type { Pipeline } from "../src/ci/config";
import type { ApiDeps } from "../src/api/v3/helpers";
import type { EnrouteClient } from "../src/enroute/api/client";
import { mintToken } from "../src/enroute/hooks/token";
import { createJsonlStore } from "../src/store/store";
import type { NotificationRecord, RepositoryMeta, RunRecord } from "../src/store/types";

const NOW = 1_700_000_000;
const DAY = 24 * 3600;
const TOKEN_SECRET = "retention-token-secret";

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempStore() {
  const dir = mkdtempSync(join(tmpdir(), "korrekt-retention-"));
  dirs.push(dir);
  return { dir, store: createJsonlStore({ dataDir: dir, lock: false }) };
}

const pipeline: Pipeline = {
  events: ["push"],
  jobs: [
    {
      id: "build",
      image: "alpine:3.20",
      steps: [{ run: "echo hi" }],
      env: {},
      needs: [],
      timeoutSeconds: 900,
      artifacts: [],
    },
  ],
};

const policy = (overrides: Partial<RetentionPolicy> = {}): RetentionPolicy => ({
  ...RETENTION_DEFAULTS,
  ...overrides,
});

/** A run that has finished, so retention is allowed to consider it. */
async function finished(
  scope: ReturnType<ReturnType<typeof createJsonlStore>["repo"]>,
  run: RunRecord,
  at: number,
) {
  const jobs = await scope.jobs.list();
  for (const job of jobs.filter((candidate) => candidate.runId === run.id)) {
    await scope.jobs.put(
      {
        ...job,
        status: "success",
        conclusion: "success",
        completedAt: at,
        version: job.version + 1,
      },
      job.version,
    );
  }
  await scope.runs.put(
    { ...run, status: "success", completedAt: at, version: run.version + 1 },
    run.version,
  );
}

describe("retention", () => {
  test("old runs go with their jobs, records and log directory, and a queued run survives", async () => {
    const { store } = tempStore();
    await store.repositories.put(
      {
        id: "acme/widgets",
        key: "acme/widgets",
        description: "",
        private: true,
        archived: false,
        defaultBranch: "main",
        createdAt: NOW,
        updatedAt: NOW,
        createdBy: { sub: "user-1", login: "octocat" },
        version: 1,
      },
      0,
    );
    const scope = store.repo("acme/widgets");
    const longAgo = NOW - 100 * DAY;

    const start = (at: number) =>
      createRun(scope, {
        repo: "acme/widgets",
        sha: "a".repeat(40),
        ref: "refs/heads/main",
        event: "push",
        pipeline,
        createdBy: "octocat",
        now: at,
      });

    const old = await start(longAgo);
    await finished(scope, old, longAgo);
    // Old and beyond the count floor, but still queued: never a candidate.
    const queued = await start(longAgo);
    const recent = await start(NOW - DAY);
    await finished(scope, recent, NOW - DAY);

    const oldDir = scope.runDir(old.id);
    writeFileSync(join(oldDir, "job.log"), "old output\n");
    const queuedDir = scope.runDir(queued.id);
    const recentDir = scope.runDir(recent.id);

    await scope.artifacts.put(
      {
        id: "art-1",
        version: 1,
        repo: "acme/widgets",
        runId: old.id,
        runNumber: old.number,
        jobId: "job-1",
        jobName: "build",
        name: "dist",
        sizeBytes: 3,
        file: "dist.zip",
        createdAt: longAgo,
      },
      0,
    );

    const report = await runRetention(store, NOW, policy({ keepRuns: 1, runDays: 30 }));

    expect(report.runs).toBe(1);
    expect(report.jobs).toBe(1);
    expect(report.artifacts).toBe(1);

    expect(await scope.runs.get(old.id)).toBeUndefined();
    expect((await scope.jobs.list()).filter((job) => job.runId === old.id)).toHaveLength(0);
    expect(await scope.artifacts.get("art-1")).toBeUndefined();
    expect(existsSync(oldDir)).toBe(false);

    expect((await scope.runs.get(queued.id))?.status).toBe("queued");
    expect((await scope.jobs.list()).filter((job) => job.runId === queued.id)).toHaveLength(1);
    expect(existsSync(queuedDir)).toBe(true);

    expect(await scope.runs.get(recent.id)).toBeDefined();
    expect(existsSync(recentDir)).toBe(true);
  });

  test("a read thread past the window is dropped while a fresh or unread one stays", async () => {
    const { store } = tempStore();

    const thread = (id: string, unread: boolean, updatedAt: number): NotificationRecord => ({
      id,
      version: 1,
      login: "octocat",
      repo: "acme/widgets",
      subjectType: "issue",
      subjectNumber: 1,
      reason: "comment",
      title: "Widgets #1",
      url: "http://github.localhost/acme/widgets/issues/1",
      unread,
      updatedAt,
    });

    await store.notifications.put(thread("read-old", false, NOW - 120 * DAY), 0);
    await store.notifications.put(thread("read-fresh", false, NOW - DAY), 0);
    await store.notifications.put(thread("unread-old", true, NOW - 120 * DAY), 0);

    const report = await runRetention(store, NOW, policy({ notificationDays: 90 }));

    expect(report.notifications).toBe(1);
    expect(await store.notifications.get("read-old")).toBeUndefined();
    expect(await store.notifications.get("read-fresh")).toBeDefined();
    expect(await store.notifications.get("unread-old")).toBeDefined();
  });

  test("deleting a repository removes its directory after the meta is gone", async () => {
    const { dir, store } = tempStore();
    const meta: RepositoryMeta = {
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
    };
    await store.repositories.put(meta, 0);

    const repoDir = join(dir, "acme", "widgets");
    writeFileSync(join(store.repo("acme/widgets").runDir("run-1"), "job.log"), "hi\n");
    expect(existsSync(repoDir)).toBe(true);

    let metaAtDelete: boolean | undefined;
    const enroute = {
      async getRepository(key: string) {
        return {
          key,
          defaultBranch: "refs/heads/main",
          lastPush: NOW,
          objectFormat: "sha1" as const,
        };
      },
      async deleteRepository() {
        metaAtDelete = await store.repositories.has("acme/widgets");
      },
    } as unknown as EnrouteClient;

    const deps: ApiDeps = {
      enroute,
      store,
      registry: {
        keys: () => ["acme/widgets"],
        has: () => true,
        ready: () => true,
        noteCreated: () => {},
        noteDeleted: () => {},
      } as never,
      publicUrl: "http://github.localhost",
      apiBaseUrl: "http://github.localhost/api/v3",
      ghesVersion: "3.13.0",
      tokenSecret: TOKEN_SECRET,
      now: () => NOW,
    };
    const api = createApiV3(deps);
    const token = mintToken(
      {
        sub: "user-1",
        login: "octocat",
        groups: ["korrekt:acme:write"],
        exp: NOW + 3600,
        iat: NOW,
        jti: "j-1",
      },
      TOKEN_SECRET,
    );

    const response = await api.request(
      new Request("http://github.localhost/repos/acme/widgets", {
        method: "DELETE",
        headers: { authorization: `Bearer ${token}` },
      }),
    );

    expect(response.status).toBe(204);
    expect(metaAtDelete).toBe(true);
    expect(await store.repositories.get("acme/widgets")).toBeUndefined();
    expect(existsSync(repoDir)).toBe(false);
  });
});
