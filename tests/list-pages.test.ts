/**
 * The paged list paths against the scan they replace.
 *
 * `docs/contributor/performance.md` measured two list endpoints that read a whole
 * collection to answer one page. `listPage`/`count` narrow in SQL instead, and this file
 * is the proof that the answer did not change: every case below asks the same route twice,
 * once with a parameter SQL cannot express (`probe=scan`, which the route has always
 * ignored) so it takes the in-memory path, and compares the two response bodies as text.
 */

import { afterEach, describe, expect, test } from "bun:test";

import { createApp } from "../src/app";
import { issueListQuery, selectIssues } from "../src/api/v3/issues";
import { pullListQuery, selectPulls } from "../src/api/v3/pulls";
import type { ApiDeps } from "../src/api/v3/helpers";
import type { EnrouteClient } from "../src/enroute/api/client";
import type { EnrouteRepository } from "../src/enroute/api/repository";
import type { RepositoryRegistry } from "../src/enroute/api/registry";
import { mintToken } from "../src/enroute/hooks/token";
import { loadMigrations, migrate } from "../src/store/migrate";
import { EXPECTED_SCHEMA_VERSION } from "../src/store/schema";
import { sqliteDriver, type SqlDriver, type SqlParams } from "../src/store/sql";
import { filterInSql } from "../src/store/sql-collection";
import { createSqlStore, type SqlStore } from "../src/store/sql-store";
import type {
  CommentRecord,
  IssueRecord,
  MilestoneRecord,
  PullRecord,
  RepositoryMeta,
} from "../src/store/types";

const NOW = 1_700_000_000;
const KEY = "acme/widgets";
const OTHER = "acme/tools";

const closers: Array<() => void> = [];

afterEach(() => {
  for (const close of closers.splice(0)) close();
});

interface Seen {
  sql: string;
  params: SqlParams;
}

/** Records what the route asked the store for, so "it paged" is a fact and not a wish. */
function recordingDriver(base: SqlDriver): SqlDriver & { seen: Seen[] } {
  const seen: Seen[] = [];
  const driver: SqlDriver = {
    query(sql, params, level) {
      seen.push({ sql, params: params ?? [] });
      return base.query(sql, params, level);
    },
    execute: (sql, params) => base.execute(sql, params),
    executeRows: (sql, params) => base.executeRows(sql, params),
    batch: (statements) => base.batch(statements),
    exec: (sql) => base.exec(sql),
    close: () => base.close(),
  };
  return Object.assign(driver, { seen });
}

/** How many times one collection was read in full: `list()` selects every document. */
function fullReads(driver: SqlDriver & { seen: Seen[] }, kind: string): number {
  return driver.seen.filter(
    ({ sql, params }) =>
      params[0] === kind &&
      sql.includes("SELECT id, version, doc") &&
      sql.includes("ORDER BY updated_at ASC, id ASC") &&
      !sql.includes("LIMIT") &&
      !sql.includes(" IN ("),
  ).length;
}

function issue(index: number): IssueRecord {
  return {
    id: String(index),
    version: 1,
    number: index,
    title: `Issue ${index}`,
    body: `Body ${index}`,
    state: index % 3 === 0 ? "closed" : "open",
    locked: false,
    author:
      index % 4 === 0 ? { sub: "user-2", login: "hubot" } : { sub: "user-1", login: "octocat" },
    assignees: index % 5 === 0 ? ["octocat"] : index % 11 === 0 ? ["hubot"] : [],
    labels:
      index % 2 === 0
        ? index % 6 === 0
          ? ["bug", "ui"]
          : ["bug"]
        : index % 13 === 0
          ? // NOCASE folds ASCII only; the route's `toLowerCase` folds this as well, so a
            // query naming it has to take the scan (see the inexpressible-filter test).
            ["Büg"]
          : [],
    ...(index % 4 === 0 ? { milestone: 1 } : index % 7 === 0 ? { milestone: 2 } : {}),
    // Deliberately not the number of comments seeded below: `sort=comments` reads this
    // field, while the rendered `comments` count comes from the comments themselves.
    commentCount: index % 3,
    createdAt: NOW + index,
    // Timestamps repeat on purpose: the route's sort is stable, so a page must keep
    // `list()`'s order for equal keys.
    updatedAt: NOW + (index % 9),
    ...(index % 3 === 0 ? { closedAt: NOW + index + 60 } : {}),
  };
}

function pull(index: number): PullRecord {
  return {
    id: String(100 + index),
    version: 1,
    number: 100 + index,
    title: `Pull ${index}`,
    body: `Body ${index}`,
    state: index % 4 === 0 ? "merged" : index % 3 === 0 ? "closed" : "open",
    draft: false,
    author: { sub: "user-1", login: "octocat" },
    headRef: `feature/${index}`,
    headSha: "a".repeat(40),
    baseRef: index % 5 === 0 ? "dev" : "main",
    baseSha: "b".repeat(40),
    labels: index % 2 === 0 ? ["bug"] : [],
    assignees: index % 4 === 0 ? ["hubot"] : [],
    createdAt: NOW + index,
    updatedAt: NOW + (index % 5),
    ...(index % 4 === 0 ? { mergedAt: NOW + index + 30 } : {}),
  };
}

function comment(index: number, type: "issue" | "pull", number: number): CommentRecord {
  return {
    id: `comment-${type}-${number}-${index}`,
    version: 1,
    subjectType: type,
    subjectNumber: number,
    author: { sub: "user-1", login: "octocat" },
    body: `Comment ${index}`,
    createdAt: NOW,
    updatedAt: NOW,
  };
}

async function fixture() {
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
function scanned(path: string): string {
  return `${path}${path.includes("?") ? "&" : "?"}probe=scan`;
}

interface Pair {
  paged: string;
  scanned: string;
  pagedLink: string | null;
  scannedLink: string | null;
}

async function pair(request: (path: string) => Promise<Response>, path: string): Promise<Pair> {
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
function issueCases(): string[] {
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

function pullCases(): string[] {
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

describe("the issue list page", () => {
  test("answers every filter combination exactly as the scan does", async () => {
    const { request } = await fixture();
    const base = `/api/v3/repos/${KEY}/issues`;
    for (const query of issueCases()) {
      for (const page of [1, 2, 6, 9]) {
        const path = `${base}?${query}&page=${page}`;
        const { paged, scanned: expected, pagedLink, scannedLink } = await pair(request, path);
        expect(paged).toBe(expected);
        expect(pagedLink).toBe(scannedLink);
      }
    }
  }, 120_000);

  test("orders by every sort key, both directions, as the scan does", async () => {
    const { request } = await fixture();
    const base = `/api/v3/repos/${KEY}/issues`;
    for (const sort of ["created", "updated", "comments", "unknown"]) {
      for (const direction of ["asc", "desc"]) {
        for (const extra of ["", "&state=all", "&creator=octocat&labels=bug"]) {
          const path = `${base}?sort=${sort}&direction=${direction}&per_page=9&page=2${extra}`;
          const { paged, scanned: expected, pagedLink, scannedLink } = await pair(request, path);
          expect(paged).toBe(expected);
          expect(pagedLink).toBe(scannedLink);
        }
      }
    }
  }, 60_000);

  test("renders the comment and milestone counts the records hold", async () => {
    const { request, store } = await fixture();
    const repo = store.repo(KEY);
    const response = await request(`/api/v3/repos/${KEY}/issues?state=all&per_page=100`);
    const body = (await response.json()) as Array<{
      number: number;
      comments: number;
      milestone: { number: number; open_issues: number; closed_issues: number } | null;
    }>;

    const comments = await repo.comments.list();
    const issues = await repo.issues.list();
    for (const item of body) {
      expect(item.comments).toBe(
        comments.filter(
          (comment) => comment.subjectType === "issue" && comment.subjectNumber === item.number,
        ).length,
      );
      if (item.milestone) {
        const assigned = issues.filter((issue) => issue.milestone === item.milestone?.number);
        expect(item.milestone.open_issues).toBe(
          assigned.filter((issue) => issue.state === "open").length,
        );
        expect(item.milestone.closed_issues).toBe(
          assigned.filter((issue) => issue.state === "closed").length,
        );
      }
    }

    // The grouped query the route actually reads, per subject and for the whole page.
    const counted = await repo.commentCounts?.(
      "issue",
      body.map((item) => item.number),
    );
    for (const item of body) {
      expect(counted?.get(item.number) ?? 0).toBe(item.comments);
    }
  }, 60_000);

  test("count and page describe the same filtered set", async () => {
    const { store, request } = await fixture();
    const repo = store.repo(KEY);
    const all = await repo.issues.list();
    for (const query of issueCases()) {
      const parsed = issueListQuery(Object.fromEntries(new URLSearchParams(query)));
      const expected = selectIssues(all, parsed);
      expect(await repo.issues.count?.(parsed.filter)).toBe(expected.length);

      // The Link header pages through the same set, whichever page was asked for.
      const first = await request(`/api/v3/repos/${KEY}/issues?${query}&page=1`);
      const link = first.headers.get("link") ?? "";
      const last = /page=(\d+)>; rel="last"/.exec(link);
      const pages = Math.max(1, Math.ceil(expected.length / 7));
      expect(Number(last?.[1] ?? 1)).toBe(pages);
    }
  }, 60_000);

  test("a filter SQL cannot express still scans, and still answers", async () => {
    const { request, driver } = await fixture();

    const before = fullReads(driver, "issues");
    const plain = await request(`/api/v3/repos/${KEY}/issues?labels=bug&per_page=5`);
    expect(plain.status).toBe(200);
    // The expressible query was answered by the page, not by a read of the collection.
    expect(fullReads(driver, "issues")).toBe(before);

    // `NOCASE` cannot fold a non-ASCII letter, so this one must not reach the page.
    const folded = await request(`/api/v3/repos/${KEY}/issues?state=all&labels=büg&per_page=5`);
    expect(folded.status).toBe(200);
    expect(fullReads(driver, "issues")).toBeGreaterThan(before);
    expect(await folded.json()).toHaveLength(2);

    // An unknown parameter keeps the scan, because the route cannot know what it means.
    const scanBefore = fullReads(driver, "issues");
    await request(`/api/v3/repos/${KEY}/issues?state=all&per_page=5&q=needle`);
    expect(fullReads(driver, "issues")).toBeGreaterThan(scanBefore);
  }, 60_000);

  test("knows which filters SQL can express", () => {
    expect(filterInSql({})).toBe(true);
    expect(filterInSql({ labels: ["bug", "ui"] })).toBe(true);
    expect(filterInSql({ labels: ["büg"] })).toBe(false);
    expect(issueListQuery({ q: "needle" }).expressible).toBe(false);
    expect(issueListQuery({ milestone: "one" }).expressible).toBe(false);
    expect(issueListQuery({ state: "all", labels: "bug", milestone: "none" }).expressible).toBe(
      true,
    );
  });
});

describe("the pull list page", () => {
  test("answers every filter combination exactly as the scan does", async () => {
    const { request } = await fixture();
    const base = `/api/v3/repos/${KEY}/pulls`;
    for (const query of pullCases()) {
      // Parameters a pull list has never honoured must stay ignored on both paths.
      for (const ignored of ["", "&labels=bug&creator=octocat&assignee=none"]) {
        for (const page of [1, 2, 3, 9]) {
          const path = `${base}?${query}&page=${page}${ignored}`;
          const { paged, scanned: expected, pagedLink, scannedLink } = await pair(request, path);
          expect(paged).toBe(expected);
          expect(pagedLink).toBe(scannedLink);
        }
      }
    }
  }, 120_000);

  test("counts the closed bucket the way the list does, merged included", async () => {
    const { store } = await fixture();
    const repo = store.repo(KEY);
    const all = await repo.pulls.list();
    const closed = selectPulls(all, pullListQuery({ state: "closed" }));
    expect(closed.length).toBe(all.filter((pull) => pull.state !== "open").length);
    expect(await repo.pulls.count?.({ stateNot: "open" })).toBe(closed.length);
  });
});

describe("the repository list", () => {
  test("counts open issues and pulls instead of listing them", async () => {
    const { request, driver } = await fixture();
    const before = fullReads(driver, "issues") + fullReads(driver, "pulls");
    const response = await request("/api/v3/repositories?per_page=100");
    expect(response.status).toBe(200);
    // Two repositories, neither collection read: the counts answered it.
    expect(fullReads(driver, "issues") + fullReads(driver, "pulls")).toBe(before);

    const body = (await response.json()) as Array<{ full_name: string; open_issues_count: number }>;
    // 45 issues, every third closed: 30 open. Twelve pulls, three merged and three closed:
    // six open. `acme/tools` holds one of each.
    expect(body.map((repo) => [repo.full_name, repo.open_issues_count])).toEqual([
      [KEY, 36],
      [OTHER, 2],
    ]);
  }, 60_000);
});
