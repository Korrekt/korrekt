import { expect } from "bun:test";

import { createApp } from "../../src/app";
import type { ApiDeps } from "../../src/api/v3/helpers";
import type { EnrouteClient } from "../../src/enroute/api/client";
import type { EnrouteRepository } from "../../src/enroute/api/repository";
import type { RepositoryRegistry } from "../../src/enroute/api/registry";
import { mintToken } from "../../src/enroute/hooks/token";
import { loadMigrations, migrate } from "../../src/store/migrate";
import { EXPECTED_SCHEMA_VERSION } from "../../src/store/schema";
import { sqliteDriver } from "../../src/store/sql";
import { createSqlStore, type SqlStore } from "../../src/store/sql-store";
import type { MilestoneRecord, RepositoryMeta } from "../../src/store/types";
import { KEY, NOW, OTHER, closers, comment, issue, pull, recordingDriver } from "./fixtures";

export async function fixture() {
  const driver = recordingDriver(sqliteDriver(":memory:"));
  await migrate({
    driver,
    owner: "test",
    now: NOW,
    expectedVersion: EXPECTED_SCHEMA_VERSION,
    migrations: loadMigrations(),
    waitMs: 100,
  });
  const store: SqlStore = await createSqlStore({
    driver,
    now: () => NOW,
    expectedVersion: EXPECTED_SCHEMA_VERSION,
  });
  closers.push(() => store.close());

  const repositories: EnrouteRepository[] = [KEY, OTHER].map((key) => ({
    key,
    defaultBranch: "refs/heads/main",
    lastPush: NOW,
    objectFormat: "sha1",
  }));

  for (const repo of repositories) {
    const meta: RepositoryMeta = {
      id: repo.key,
      key: repo.key,
      description: repo.key,
      private: false,
      archived: false,
      defaultBranch: "main",
      createdAt: NOW,
      updatedAt: NOW,
      createdBy: { sub: "user-1", login: "octocat" },
      version: 1,
    };
    await store.repositories.put(meta, 0);
  }

  const widgets = store.repo(KEY);
  for (const number of [1, 2]) {
    const milestone: MilestoneRecord = {
      id: String(number),
      version: 1,
      number,
      title: `v${number}`,
      description: "",
      state: number === 1 ? "open" : "closed",
      createdAt: NOW,
      updatedAt: NOW,
    };
    await widgets.milestones.put(milestone, 0);
  }
  for (const name of ["bug", "ui", "Büg"]) {
    await widgets.labels.put({ id: name, version: 1, name, color: "ededed", description: "" }, 0);
  }

  for (let index = 1; index <= 45; index += 1) {
    await widgets.issues.put(issue(index), 0);
    for (let k = 0; k < index % 4; k += 1) {
      await widgets.comments.put(comment(k, "issue", index), 0);
    }
    // A pull's comments share the number space and must not be counted as the issue's.
    await widgets.comments.put(comment(0, "pull", index), 0);
  }

  for (let index = 1; index <= 12; index += 1) {
    await widgets.pulls.put(pull(index), 0);
  }

  // The other repository has review state too, so the repository list must count it
  // rather than inherit the busy one's answer.
  const tools = store.repo(OTHER);
  await tools.issues.put(
    {
      ...issue(1),
      id: "1",
      number: 1,
      milestone: undefined,
      labels: [],
      assignees: [],
      createdAt: NOW,
      updatedAt: NOW,
    },
    0,
  );
  await tools.pulls.put({ ...pull(1), id: "10", number: 10, state: "open" }, 0);
  await tools.pulls.put({ ...pull(2), id: "11", number: 11, state: "merged" }, 0);

  const registry: RepositoryRegistry = {
    ready: () => true,
    has: (key) => key === KEY || key === OTHER,
    keys: () => [KEY, OTHER],
    refresh: async () => {},
    start: () => {},
    stop: () => {},
    noteCreated: () => {},
    noteDeleted: () => {},
    lastError: () => undefined,
  };

  const enroute = {
    async getRepository(key: string) {
      const found = repositories.find((repo) => repo.key === key);
      if (!found) throw new Error(`no such repository: ${key}`);
      return found;
    },
    close() {},
  } as unknown as EnrouteClient;

  const deps: ApiDeps = {
    enroute,
    store,
    registry,
    publicUrl: "http://github.localhost",
    apiBaseUrl: "http://api.github.localhost",
    ghesVersion: "3.13.0",
    tokenSecret: "test-secret",
    now: () => NOW,
  };

  const app = createApp({
    hooksUrl: "http://app:3000/api/enroute/hooks",
    getHookPublicKey: () => undefined,
    now: () => NOW,
    authorize: { tokenSecret: "test-secret" },
    api: { deps, apiHost: "api.github.localhost", publicUrl: "http://github.localhost" },
  });

  const token = mintToken(
    {
      sub: "user-1",
      login: "octocat",
      name: "Octo Cat",
      email: "octocat@example.com",
      groups: ["korrekt:acme:write"],
      exp: NOW + 3600,
      iat: NOW,
      jti: "list-pages",
    },
    "test-secret",
  );

  const request = async (path: string) =>
    app.request(path, { headers: { authorization: `Bearer ${token}` } });

  return { app, request, store, driver };
}

/** The same URL with a parameter the route ignores, so the scan answers it. */
export function scanned(path: string): string {
  return `${path}${path.includes("?") ? "&" : "?"}probe=scan`;
}

export interface Pair {
  paged: string;
  scanned: string;
  pagedLink: string | null;
  scannedLink: string | null;
}

export async function pair(
  request: (path: string) => Promise<Response>,
  path: string,
): Promise<Pair> {
  const paged = await request(path);
  const scan = await request(scanned(path));
  expect(paged.status).toBe(200);
  expect(scan.status).toBe(200);
  return {
    paged: await paged.text(),
    scanned: await scan.text(),
    // `setLink` builds its URLs from the request, so the scan's own parameter is in them.
    pagedLink: (paged.headers.get("link") ?? "").replaceAll("&probe=scan", ""),
    scannedLink: (scan.headers.get("link") ?? "").replaceAll("&probe=scan", ""),
  };
}

/** Filter combinations covering every narrowable field. */
export function issueCases(): string[] {
  const cases: string[] = [];
  for (const state of ["all", "open", "closed"]) {
    for (const labels of ["", "bug", "bug,ui", "BUG"]) {
      for (const milestone of ["", "1", "none"]) {
        for (const assignee of ["", "octocat", "none"]) {
          const query = new URLSearchParams({ state, per_page: "7" });
          if (labels) query.set("labels", labels);
          if (milestone) query.set("milestone", milestone);
          if (assignee) query.set("assignee", assignee);
          cases.push(query.toString());
        }
      }
    }
  }
  return cases;
}

export function pullCases(): string[] {
  const cases: string[] = [];
  for (const state of ["all", "open", "closed", "merged"]) {
    for (const head of ["", "feature/1", "own:feature/2"]) {
      for (const base of ["", "main", "dev"]) {
        const query = new URLSearchParams({ state, per_page: "5" });
        if (head) query.set("head", head);
        if (base) query.set("base", base);
        cases.push(query.toString());
      }
    }
  }
  return cases;
}
