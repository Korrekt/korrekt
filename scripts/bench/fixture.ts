import { loadMigrations, migrate } from "../../src/store/migrate";
import { EXPECTED_SCHEMA_VERSION } from "../../src/store/schema";
import { type SqlDriver, type SqlStatement } from "../../src/store/sql";
import { rebuildSearchIndex } from "../../src/store/search-index";
import type {
  CommentRecord,
  IssueRecord,
  NotificationRecord,
  PullRecord,
  RepositoryMeta,
} from "../../src/store/types";

import { BIG, NOW, SHA } from "./constants";
import { type Options } from "./options";

// ---------------------------------------------------------------------------
// Fixture

const INSERT_RECORD = `INSERT INTO records (kind, scope, id, version, doc, created_at, updated_at)
  VALUES (?, ?, ?, ?, ?, ?, ?)`;

const UPSERT_SEARCH = `INSERT INTO search (kind, scope, id, title, body)
  VALUES (?, ?, ?, ?, ?)`;

interface SeedRow {
  kind: string;
  scope: string;
  id: string;
  doc: string;
  createdAt: number;
  updatedAt: number;
  search?: { title: string; body: string };
}

async function seedRows(driver: SqlDriver, rows: AsyncIterable<SeedRow>): Promise<void> {
  let buffer: SqlStatement[] = [];
  for await (const row of rows) {
    buffer.push({
      sql: INSERT_RECORD,
      params: [row.kind, row.scope, row.id, 1, row.doc, row.createdAt, row.updatedAt],
    });
    if (row.search) {
      buffer.push({
        sql: UPSERT_SEARCH,
        params: [row.kind, row.scope, row.id, row.search.title, row.search.body],
      });
    }
    if (buffer.length >= 2_000) {
      await driver.batch(buffer);
      buffer = [];
    }
  }
  if (buffer.length > 0) await driver.batch(buffer);
}

function actor(login: string) {
  return { sub: `user-${login}`, login };
}

function phrases(index: number): string {
  return [
    "The widget pipeline stalls when a queue drains faster than the scheduler refills it.",
    "Steps to reproduce are in the attached trace; the retry loop never backs off.",
    "This is a follow-up to the design discussion about batching.",
    "Expected behaviour is documented in the contributor guide.",
    "Observed on a clean checkout with the default configuration.",
  ][index % 5] as string;
}

function commentText(index: number): string {
  const needle = index % 100 === 0 ? "needle " : "";
  return `${needle}Comment ${index}: I reproduced this on the pinned toolchain and left a trace.`;
}

function issueBody(index: number): string {
  // One issue in a hundred carries the bench term, so a search must find a small result
  // set rather than every row: the scan still has to read all of them.
  const needle = index % 100 === 0 ? "needle" : "widget";
  return `${phrases(index)} The failing component mentions ${needle} in its log line.`;
}

async function* repositories(total: number): AsyncIterable<SeedRow> {
  // The big repository sorts last so code and commit search walk the small ones first,
  // which is the realistic worst case for their scan caps.
  for (let index = 1; index < total; index += 1) {
    const key = `acme/repo-${String(index).padStart(4, "0")}`;
    const meta: RepositoryMeta = {
      id: key,
      key,
      description: `Sample repository ${index} for the volume benchmark`,
      private: false,
      archived: false,
      defaultBranch: "main",
      createdAt: NOW,
      updatedAt: NOW,
      createdBy: actor("octocat"),
      version: 1,
    };
    yield {
      kind: "repositories",
      scope: "",
      id: key,
      doc: JSON.stringify(meta),
      createdAt: NOW,
      updatedAt: NOW,
      search: { title: key, body: `${meta.description}\nhomepage` },
    };
  }

  const meta: RepositoryMeta = {
    id: BIG,
    key: BIG,
    description: "The repository the fixture loads to 100,000 issues",
    private: false,
    archived: false,
    defaultBranch: "main",
    createdAt: NOW,
    updatedAt: NOW,
    createdBy: actor("octocat"),
    version: 1,
  };
  yield {
    kind: "repositories",
    scope: "",
    id: BIG,
    doc: JSON.stringify(meta),
    createdAt: NOW,
    updatedAt: NOW,
    search: { title: BIG, body: meta.description },
  };
}

async function* issues(total: number): AsyncIterable<SeedRow> {
  for (let index = 1; index <= total; index += 1) {
    const record: IssueRecord = {
      id: String(index),
      version: 1,
      number: index,
      title: `Issue ${index}: ${index % 7 === 0 ? "scheduler" : "widget"} stalls under load`,
      body: issueBody(index),
      state: index % 3 === 0 ? "closed" : "open",
      locked: false,
      author: actor(`author-${index % 100}`),
      assignees: index % 11 === 0 ? [`author-${(index + 7) % 100}`] : [],
      labels: index % 5 === 0 ? ["bug"] : index % 13 === 0 ? ["enhancement"] : [],
      ...(index % 17 === 0 ? { milestone: (index % 20) + 1 } : {}),
      commentCount: 0,
      createdAt: NOW - total + index,
      updatedAt: NOW - total + index,
      ...(index % 3 === 0 ? { closedAt: NOW - total + index + 60 } : {}),
    };
    yield {
      kind: "issues",
      scope: BIG,
      id: record.id,
      doc: JSON.stringify(record),
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
      search: { title: record.title, body: record.body },
    };
  }
}

async function* comments(total: number, issuesTotal: number): AsyncIterable<SeedRow> {
  for (let index = 1; index <= total; index += 1) {
    // Spread comments evenly so every issue has a discussion; the search reads all of
    // them, which is the point of the measurement.
    const subjectNumber = issuesTotal === 0 ? 1 : ((index - 1) % issuesTotal) + 1;
    const record: CommentRecord = {
      id: `comment-${index}`,
      version: 1,
      subjectType: "issue",
      subjectNumber,
      author: actor(`commenter-${index % 200}`),
      body: commentText(index),
      createdAt: NOW - total + index,
      updatedAt: NOW - total + index,
    };
    yield {
      kind: "comments",
      scope: BIG,
      id: record.id,
      doc: JSON.stringify(record),
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
    };
  }
}

async function* pulls(total: number): AsyncIterable<SeedRow> {
  for (let index = 1; index <= total; index += 1) {
    const record: PullRecord = {
      id: String(100_000 + index),
      version: 1,
      number: 100_000 + index,
      title: `Pull request ${index}: ${index % 2 === 0 ? "scheduler" : "widget"} refactor`,
      body: issueBody(index),
      state: index % 4 === 0 ? "merged" : "open",
      draft: index % 9 === 0,
      author: actor(`author-${index % 100}`),
      headRef: `feature/${index}`,
      headSha: SHA,
      baseRef: "main",
      baseSha: SHA,
      labels: index % 6 === 0 ? ["bug"] : [],
      assignees: [],
      requestedReviewers: index % 8 === 0 ? [`reviewer-${index % 20}`] : [],
      createdAt: NOW - total + index,
      updatedAt: NOW - total + index,
      ...(index % 4 === 0 ? { mergedAt: NOW - total + index + 30 } : {}),
    };
    yield {
      kind: "pulls",
      scope: BIG,
      id: record.id,
      doc: JSON.stringify(record),
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
      search: { title: record.title, body: record.body },
    };
  }
}

async function* notifications(total: number): AsyncIterable<SeedRow> {
  // `GET /notifications` filters by login, so most rows belong to somebody else: the
  // filter is part of the measured cost.
  for (let index = 1; index <= total; index += 1) {
    const viewer = index % 5 === 0;
    const record: NotificationRecord = {
      id: `notification-${index}`,
      version: 1,
      login: viewer ? "octocat" : `author-${index % 100}`,
      repo: BIG,
      subjectType: index % 2 === 0 ? "issue" : "pull",
      subjectNumber: index % 2 === 0 ? (index % 1_000) + 1 : 100_000 + (index % 1_000),
      reason: index % 3 === 0 ? "mention" : "comment",
      title: `Notification ${index}: widget activity`,
      url: `http://github.localhost/${BIG}`,
      unread: index % 2 === 0,
      updatedAt: NOW - total + index,
    };
    yield {
      kind: "notifications",
      scope: "",
      id: record.id,
      doc: JSON.stringify(record),
      createdAt: record.updatedAt,
      updatedAt: record.updatedAt,
    };
  }
}

export async function seed(driver: SqlDriver, options: Options): Promise<void> {
  await migrate({
    driver,
    owner: "bench",
    now: NOW,
    expectedVersion: EXPECTED_SCHEMA_VERSION,
    migrations: loadMigrations(),
    waitMs: 100,
  });

  const started = performance.now();
  await seedRows(driver, repositories(options.repos));
  await seedRows(driver, issues(options.issues));
  await seedRows(driver, comments(options.comments, options.issues));
  await seedRows(driver, pulls(options.pulls));
  await seedRows(driver, notifications(options.notifications));

  // The write path maintains both indexes per record; a seed of this size derives them
  // once instead. The issue index uses the repair derivation (`scripts/backfill-search`),
  // which is the same SQL the migration applies.
  await driver.exec("INSERT INTO search_fts (search_fts) VALUES ('rebuild')");
  await rebuildSearchIndex(driver);
  await driver.exec("ANALYZE");
  const elapsed = Math.round(performance.now() - started);

  const counts = await driver.query<{ kind: string; count: number }>(
    "SELECT kind, COUNT(*) AS count FROM records GROUP BY kind ORDER BY kind",
  );
  console.error(
    `seeded ${counts.map((row) => `${row.count} ${row.kind}`).join(", ")} in ${elapsed} ms`,
  );
}
