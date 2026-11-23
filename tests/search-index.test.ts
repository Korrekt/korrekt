import { afterEach, describe, expect, test } from "bun:test";

import { createApiV3 } from "../src/api/v3";
import type { ApiDeps } from "../src/api/v3/helpers";
import type { EnrouteClient } from "../src/enroute/api/client";
import { EnrouteError } from "../src/enroute/grpc/status";
import { mintToken } from "../src/enroute/hooks/token";
import { loadMigrations, migrate } from "../src/store/migrate";
import { EXPECTED_SCHEMA_VERSION } from "../src/store/schema";
import { sqliteDriver } from "../src/store/sql";
import { createSqlStore, type SqlStore } from "../src/store/sql-store";
import { rebuildSearchIndex } from "../src/store/search-index";
import type { RepositoryMeta } from "../src/store/types";

const NOW = 1_700_000_000;
const REPO = "acme/widgets";

const closers: Array<() => void> = [];

afterEach(() => {
  for (const close of closers.splice(0)) close();
});

function meta(): RepositoryMeta {
  return {
    id: REPO,
    key: REPO,
    description: "Widgets",
    private: false,
    archived: false,
    defaultBranch: "main",
    createdAt: NOW,
    updatedAt: NOW,
    createdBy: { sub: "user-1", login: "octocat" },
    version: 1,
  };
}

function fakeEnroute(): EnrouteClient {
  return {
    async getRepository(key: string) {
      if (key !== REPO) throw new EnrouteError(5, "no such repository");
      return {
        key,
        defaultBranch: "refs/heads/main",
        lastPush: NOW,
        objectFormat: "sha1" as const,
      };
    },
    async listRefs() {
      return {
        refs: [{ name: "refs/heads/main", objectId: "a".repeat(40) }],
        defaultBranch: "refs/heads/main",
      };
    },
  } as unknown as EnrouteClient;
}

interface Harness {
  store: SqlStore;
  driver: ReturnType<typeof sqliteDriver>;
  request: (path: string, init?: RequestInit) => Promise<Response>;
  search: (q: string) => Promise<{ total_count: number; items: Array<{ number: number }> }>;
}

async function harness(): Promise<Harness> {
  const driver = sqliteDriver();
  await migrate({
    driver,
    owner: "test",
    now: NOW,
    expectedVersion: EXPECTED_SCHEMA_VERSION,
    migrations: loadMigrations(),
    waitMs: 100,
  });
  const store = await createSqlStore({
    driver,
    now: () => NOW,
    expectedVersion: EXPECTED_SCHEMA_VERSION,
  });
  closers.push(() => store.close());
  await store.repositories.put(meta(), 0);

  const deps: ApiDeps = {
    enroute: fakeEnroute(),
    store,
    registry: {
      ready: () => true,
      has: (key) => key === REPO,
      keys: () => [REPO],
      refresh: async () => {},
      start: () => {},
      stop: () => {},
      noteCreated: () => {},
      noteDeleted: () => {},
      lastError: () => undefined,
    },
    publicUrl: "http://github.localhost",
    apiBaseUrl: "http://api.github.localhost",
    ghesVersion: "3.13.0",
    tokenSecret: "test-secret",
    now: () => NOW,
  };
  const api = createApiV3(deps);
  const token = mintToken(
    {
      sub: "user-1",
      login: "octocat",
      name: "Octo Cat",
      email: "octocat@example.com",
      groups: ["korrekt:acme:write"],
      exp: NOW + 3600,
      iat: NOW,
      jti: "j-1",
    },
    "test-secret",
  );

  const request = async (path: string, init: RequestInit = {}): Promise<Response> =>
    api.request(`http://github.localhost${path}`, {
      ...init,
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        ...(init.headers as Record<string, string> | undefined),
      },
    });

  const search = async (q: string) => {
    const response = await request(`/search/issues?q=${encodeURIComponent(q)}&per_page=50`);
    expect(response.status).toBe(200);
    return (await response.json()) as { total_count: number; items: Array<{ number: number }> };
  };

  return { store, driver, request, search };
}

async function createIssue(
  request: Harness["request"],
  fields: { title: string; body: string },
): Promise<number> {
  const response = await request(`/repos/${REPO}/issues`, {
    method: "POST",
    body: JSON.stringify(fields),
  });
  expect(response.status).toBe(201);
  return ((await response.json()) as { number: number }).number;
}

describe("the issue search index is maintained with the mutation", () => {
  test("a created issue is searchable immediately", async () => {
    const { store, request, search } = await harness();
    await createIssue(request, { title: "Scheduler wobbles", body: "The needle is here" });

    // A fresh store has nothing to derive, so the migration marks it complete and the
    // index — not the scan — is what the route uses.
    const candidates = await store.searchIssueCandidates({
      terms: ["needle"],
      fields: ["title", "body", "comment"],
    });
    expect(candidates?.get(REPO)?.issues.has("1")).toBe(true);

    const found = await search("needle");
    expect(found.items.map((item) => item.number)).toEqual([1]);
    // A substring, not a word prefix: the scan used `includes`, and the trigram index
    // is what keeps that answer.
    expect((await search("eedl")).items.map((item) => item.number)).toEqual([1]);
  });

  test("an edited issue stops matching its old words and matches its new ones", async () => {
    const { request, search } = await harness();
    const number = await createIssue(request, { title: "Scheduler wobbles", body: "needle" });

    const edited = await request(`/repos/${REPO}/issues/${number}`, {
      method: "PATCH",
      body: JSON.stringify({ body: "now it is a thimble" }),
    });
    expect(edited.status).toBe(200);

    expect((await search("needle")).total_count).toBe(0);
    expect((await search("thimble")).items.map((item) => item.number)).toEqual([number]);
  });

  test("a deleted issue is unsearchable immediately", async () => {
    const { request, search } = await harness();
    const number = await createIssue(request, { title: "Gone soon", body: "needle" });
    expect((await search("needle")).total_count).toBe(1);

    const removed = await request(`/repos/${REPO}/issues/${number}`, { method: "DELETE" });
    expect(removed.status).toBe(204);
    expect((await search("needle")).total_count).toBe(0);
  });

  test("a created, edited and deleted comment follows the same rule", async () => {
    const { request, search } = await harness();
    const number = await createIssue(request, { title: "Discussion", body: "widget" });

    const commented = await request(`/repos/${REPO}/issues/${number}/comments`, {
      method: "POST",
      body: JSON.stringify({ body: "a comment about zephyrs" }),
    });
    expect(commented.status).toBe(201);
    const comment = (await commented.json()) as { id: number };
    expect((await search("zephyr")).items.map((item) => item.number)).toEqual([number]);

    const edited = await request(`/repos/${REPO}/issues/comments/${comment.id}`, {
      method: "PATCH",
      body: JSON.stringify({ body: "the quokka took over" }),
    });
    expect(edited.status).toBe(200);
    expect((await search("zephyr")).total_count).toBe(0);
    expect((await search("quokka")).items.map((item) => item.number)).toEqual([number]);

    const removed = await request(`/repos/${REPO}/issues/comments/${comment.id}`, {
      method: "DELETE",
    });
    expect(removed.status).toBe(204);
    expect((await search("quokka")).total_count).toBe(0);
  });

  test("every term must appear, even in different fields", async () => {
    const { request, search } = await harness();
    const number = await createIssue(request, { title: "alpha", body: "beta" });

    expect((await search("alpha beta")).items.map((item) => item.number)).toEqual([number]);
    expect((await search("alpha gamma")).total_count).toBe(0);
  });

  test("a term too short for the index falls back to the scan", async () => {
    const { request, search } = await harness();
    const number = await createIssue(request, { title: "Scheduler wobbles", body: "needle" });

    // Two characters cannot be a trigram, so the candidate filter refuses and the
    // matcher's own substring rule answers.
    expect((await search("ee")).items.map((item) => item.number)).toEqual([number]);
  });

  test("qualifiers still decide, and in: narrows the indexed fields", async () => {
    const { request, search } = await harness();
    const titled = await request(`/repos/${REPO}/issues`, {
      method: "POST",
      body: JSON.stringify({ title: "needle in the title", body: "unrelated", labels: ["bug"] }),
    });
    expect(titled.status).toBe(201);
    const bodied = await request(`/repos/${REPO}/issues`, {
      method: "POST",
      body: JSON.stringify({
        title: "unrelated",
        body: "the needle is in the body",
        labels: ["chore"],
      }),
    });
    expect(bodied.status).toBe(201);
    const first = ((await titled.json()) as { number: number }).number;
    const second = ((await bodied.json()) as { number: number }).number;

    expect((await search("needle in:title")).items.map((item) => item.number)).toEqual([first]);
    // The index's scope filter is exact; a differently-cased `repo:` must still match
    // the way `repoAllowed` always compared it.
    expect((await search("needle repo:ACME/WIDGETS")).items.length).toBe(2);
    expect((await search("needle in:body")).items.map((item) => item.number)).toEqual([second]);
    expect((await search("needle label:bug")).items.map((item) => item.number)).toEqual([first]);
    expect((await search("needle -label:bug")).items.map((item) => item.number)).toEqual([second]);
    // An `in:` the matcher cannot read matches nothing rather than everything.
    expect((await search("needle in:readme")).total_count).toBe(0);
  });

  test("mentions: still excludes the viewer's own words when the index supplies them", async () => {
    const { store, request, search } = await harness();
    const number = await createIssue(request, { title: "Discussion", body: "the needle" });
    await store.repo(REPO).comments.put(
      {
        id: "comment-1",
        version: 1,
        subjectType: "issue",
        subjectNumber: number,
        author: { sub: "user-2", login: "hubot" },
        body: "@octocat please look",
        createdAt: NOW,
        updatedAt: NOW,
      },
      0,
    );

    expect((await search("needle mentions:octocat")).items.map((item) => item.number)).toEqual([
      number,
    ]);
  });

  test("a pull request written through the store is searchable at once", async () => {
    const { store, search } = await harness();
    await store.repo(REPO).pulls.put(
      {
        id: "7",
        version: 1,
        number: 7,
        title: "A quasar refactor",
        body: "nothing to see",
        state: "open",
        draft: false,
        author: { sub: "user-1", login: "octocat" },
        headRef: "feature",
        headSha: "a".repeat(40),
        baseRef: "main",
        baseSha: "b".repeat(40),
        createdAt: NOW,
        updatedAt: NOW,
      },
      0,
    );

    expect((await search("quasar")).items.map((item) => item.number)).toEqual([7]);
    expect((await search("quasar is:pr")).items.map((item) => item.number)).toEqual([7]);
  });

  test("the repair derivation reproduces the index and drops stale rows", async () => {
    const { store, driver, request, search } = await harness();
    const number = await createIssue(request, { title: "Discussion", body: "a needle" });
    expect((await search("needle")).items.map((item) => item.number)).toEqual([number]);

    // A row the write path would never leave: indexed, so a query sees it before the
    // repair and must not after.
    await driver.execute(
      `INSERT INTO issue_search (kind, scope, subject, field, text)
       VALUES ('issue', ?, '999', 'body', 'phantom needle')`,
      [REPO],
    );
    await driver.execute(
      `INSERT INTO issue_search_fts (rowid, text)
       SELECT rowid, text FROM issue_search WHERE subject = '999'`,
    );
    expect(
      (await store.searchIssueCandidates({ terms: ["phantom"], fields: ["body"] }))
        ?.get(REPO)
        ?.issues.has("999"),
    ).toBe(true);

    await rebuildSearchIndex(driver);

    const candidates = await store.searchIssueCandidates({
      terms: ["phantom"],
      fields: ["title", "body", "comment"],
    });
    expect(candidates?.get(REPO)?.issues.has("999") ?? false).toBe(false);
    expect((await search("needle")).items.map((item) => item.number)).toEqual([number]);
  });

  test("an upgraded store scans until the repair script derives the index", async () => {
    const driver = sqliteDriver();
    const migrations = loadMigrations();
    await migrate({
      driver,
      owner: "test",
      now: NOW,
      expectedVersion: 6,
      migrations: migrations.filter((migration) => migration.version <= 6),
      waitMs: 100,
    });

    // Write the row as the pre-0007 schema would have: a record and its FTS document,
    // with no issue_search tables to write to.
    const issue = {
      id: "1",
      version: 1,
      number: 1,
      title: "Written before the index",
      body: "an archive needle",
      state: "open",
      locked: false,
      author: { sub: "user-1", login: "octocat" },
      assignees: [],
      labels: [],
      commentCount: 0,
      createdAt: NOW,
      updatedAt: NOW,
    };
    await driver.batch([
      {
        sql: `INSERT INTO records (kind, scope, id, version, doc, created_at, updated_at)
              VALUES ('issues', ?, '1', 1, ?, ?, ?)`,
        params: [REPO, JSON.stringify(issue), NOW, NOW],
      },
      {
        sql: `INSERT INTO search (kind, scope, id, title, body) VALUES ('issues', ?, '1', ?, ?)`,
        params: [REPO, issue.title, issue.body],
      },
      {
        sql: `INSERT INTO search_fts (rowid, title, body)
              SELECT rowid, title, body FROM search WHERE kind = 'issues' AND scope = ?`,
        params: [REPO],
      },
      {
        sql: `INSERT INTO records (kind, scope, id, version, doc, created_at, updated_at)
              VALUES ('repositories', '', ?, 1, ?, ?, ?)`,
        params: [REPO, JSON.stringify(meta()), NOW, NOW],
      },
    ]);

    await migrate({
      driver,
      owner: "test",
      now: NOW,
      expectedVersion: EXPECTED_SCHEMA_VERSION,
      migrations,
      waitMs: 100,
    });

    const store = await createSqlStore({
      driver,
      now: () => NOW,
      expectedVersion: EXPECTED_SCHEMA_VERSION,
    });
    closers.push(() => store.close());
    // The migration marked the store incomplete because it already held records: the
    // route must scan rather than answer from an index that describes none of them.
    expect(
      await store.searchIssueCandidates({
        terms: ["needle"],
        fields: ["title", "body", "comment"],
      }),
    ).toBeUndefined();

    await rebuildSearchIndex(driver);
    const candidates = await store.searchIssueCandidates({
      terms: ["needle"],
      fields: ["title", "body", "comment"],
    });
    expect(candidates?.get(REPO)?.issues.has("1")).toBe(true);
  });
});
