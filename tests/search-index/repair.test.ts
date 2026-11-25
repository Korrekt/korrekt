import { afterEach, describe, expect, test } from "bun:test";
import { loadMigrations, migrate } from "../../src/store/migrate";
import { EXPECTED_SCHEMA_VERSION } from "../../src/store/schema";
import { sqliteDriver } from "../../src/store/sql";
import { createSqlStore } from "../../src/store/sql-store";
import { rebuildSearchIndex } from "../../src/store/search-index";
import { NOW, REPO, closers, cleanup, meta, harness, createIssue } from "./fixtures";

afterEach(cleanup);

describe("the issue search index is maintained with the mutation", () => {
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
