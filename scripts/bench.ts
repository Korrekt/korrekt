/**
 * Measure Korrekt at the volume a real import produces, before deciding whether search
 * needs an index (0007's ">100k records in one table" trigger, 0023's open trade).
 *
 *   bun scripts/bench.ts
 *   bun scripts/bench.ts --issues 20000 --iterations 5
 *   bun scripts/bench.ts --only issue-search,repos --json
 *
 * The application is created in this process with `createApp` over the same
 * `bun:sqlite` driver the tests use, so the numbers describe the real routes without a
 * container, a cluster or Enroute. The seeded database lives in a fresh temporary
 * directory and is removed on exit unless `--keep` is given, so two runs cannot share
 * pages and a rerun starts from the same fixture.
 *
 * Seeding writes the same rows `SqlCollection.put` writes (a `records` row plus, for the
 * kinds FTS5 indexes, a `search` row) and rebuilds `search_fts` once at the end. It does
 * not exercise the write path: this measures reads at volume, not insertion throughput.
 */

import { mkdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { cpus, totalmem, type } from "node:os";
import { join } from "node:path";
import { mkdtempSync } from "node:fs";

import { createApp } from "../src/app";
import type { ApiDeps } from "../src/api/v3/helpers";
import type { EnrouteClient } from "../src/enroute/api/client";
import { EnrouteError } from "../src/enroute/grpc/status";
import { mintToken } from "../src/enroute/hooks/token";
import { windowStart } from "../src/store/api-usage";
import type { ApiUsageStore } from "../src/store/types";
import type { RepositoryRegistry } from "../src/enroute/api/registry";
import { loadMigrations, migrate } from "../src/store/migrate";
import { EXPECTED_SCHEMA_VERSION } from "../src/store/schema";
import { sqliteDriver, type SqlDriver, type SqlStatement } from "../src/store/sql";
import { createSqlStore, type SqlStore } from "../src/store/sql-store";
import { rebuildSearchIndex } from "../src/store/search-index";
import type {
  CommentRecord,
  IssueRecord,
  NotificationRecord,
  PullRecord,
  RepositoryMeta,
} from "../src/store/types";

const NOW = 1_700_000_000;
const BIG = "bench/main";
const SHA = "a".repeat(40);
const TREE = "b".repeat(40);

interface Options {
  repos: number;
  issues: number;
  comments: number;
  pulls: number;
  notifications: number;
  iterations: number;
  warmup: number;
  budgetMs: number;
  maxSampleMs: number;
  only: Set<string> | undefined;
  json: boolean;
  keep: boolean;
  dir: string | undefined;
}

function number(value: string | undefined, fallback: number, name: string): number {
  if (value === undefined) return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 0) {
    throw new Error(`--${name} must be a non-negative integer, got ${JSON.stringify(value)}`);
  }
  return parsed;
}

function parseArgs(argv: string[]): Options {
  const options: Options = {
    repos: 5_000,
    issues: 100_000,
    comments: 300_000,
    pulls: 10_000,
    notifications: 10_000,
    iterations: 20,
    warmup: 2,
    budgetMs: 30_000,
    maxSampleMs: 60_000,
    only: undefined,
    json: false,
    keep: false,
    dir: undefined,
  };

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index] ?? "";
    const value = () => argv[index + 1];
    switch (arg) {
      case "--repos":
        options.repos = number(value(), options.repos, "repos");
        index += 1;
        break;
      case "--issues":
        options.issues = number(value(), options.issues, "issues");
        index += 1;
        break;
      case "--comments":
        options.comments = number(value(), options.comments, "comments");
        index += 1;
        break;
      case "--pulls":
        options.pulls = number(value(), options.pulls, "pulls");
        index += 1;
        break;
      case "--notifications":
        options.notifications = number(value(), options.notifications, "notifications");
        index += 1;
        break;
      case "--iterations":
        options.iterations = number(value(), options.iterations, "iterations");
        index += 1;
        break;
      case "--warmup":
        options.warmup = number(value(), options.warmup, "warmup");
        index += 1;
        break;
      case "--budget-ms":
        options.budgetMs = number(value(), options.budgetMs, "budget-ms");
        index += 1;
        break;
      case "--max-sample-ms":
        options.maxSampleMs = number(value(), options.maxSampleMs, "max-sample-ms");
        index += 1;
        break;
      case "--only":
        options.only = new Set(
          (value() ?? "")
            .split(",")
            .map((name) => name.trim())
            .filter(Boolean),
        );
        index += 1;
        break;
      case "--dir":
        options.dir = value();
        index += 1;
        break;
      case "--json":
        options.json = true;
        break;
      case "--keep":
        options.keep = true;
        break;
      case "--help":
      case "-h":
        printHelp();
        process.exit(0);
        break;
      default:
        throw new Error(`unknown option ${JSON.stringify(arg)} (try --help)`);
    }
  }

  if (options.iterations < 1) throw new Error("--iterations must be at least 1");
  if (options.repos < 1)
    throw new Error("--repos must be at least 1 for the fixture's big repository");
  return options;
}

function printHelp(): void {
  console.log(`Korrekt volume benchmark

  bun scripts/bench.ts [options]

  --repos N           repositories in the fixture, including ${BIG} (default 5000)
  --issues N          issues in ${BIG} (default 100000)
  --comments N        comments on those issues (default 300000)
  --pulls N           pull requests in ${BIG} (default 10000)
  --notifications N   notification rows, a fifth addressed to the viewer (default 10000)
  --iterations N      samples per scenario (default 20)
  --warmup N          discarded requests before sampling (default 2)
  --budget-ms N       stop a scenario after this long, with at least 5 samples (default 30000)
  --max-sample-ms N   stop a scenario after a single sample this slow (default 60000)
  --only a,b          run only the named scenarios
  --dir PATH          seed into PATH instead of a fresh temporary directory
  --json              print the result as JSON
  --keep              keep the seeded database and print its path

  Scenarios: issue-list, issue-list-deep, issue-search, code-search, commit-search,
             notifications, repos, projection-load`);
}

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

async function seed(driver: SqlDriver, options: Options): Promise<void> {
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

// ---------------------------------------------------------------------------
// A fake Enroute: repository existence, one branch and a bounded blob tree.

function fakeEnroute(keys: string[]): EnrouteClient {
  const known = new Set(keys);
  const files = Array.from({ length: 200 }, (_, index) => {
    const text =
      index % 10 === 0
        ? `export const needle = ${index};\n`
        : `export const widget${index} = ${index};\n`;
    return {
      path: `src/module-${String(index).padStart(3, "0")}.ts`,
      objectId: `blob-${index}`,
      text,
    };
  });
  const blobs = new Map(files.map((file) => [file.objectId, new TextEncoder().encode(file.text)]));

  const commits = Array.from({ length: 100 }, (_, index) => ({
    id: `${String(index).padStart(40, "0")}`,
    parentIds: [] as string[],
    treeId: TREE,
    author: { name: "Octo Cat", email: "octocat@example.com", timestamp: NOW - index * 60 },
    committer: { name: "Octo Cat", email: "octocat@example.com", timestamp: NOW - index * 60 },
    summary:
      index % 20 === 0 ? `Fix needle handling in module ${index}` : `Refactor widget ${index}`,
    body: "The scheduler now drains in order.",
  }));

  return {
    async getRepository(key: string) {
      if (!known.has(key)) throw new EnrouteError(5, "no such repository");
      return {
        key,
        defaultBranch: "refs/heads/main",
        lastPush: NOW,
        objectFormat: "sha1" as const,
      };
    },
    async listAllRepositories() {
      return keys.map((key) => ({
        key,
        defaultBranch: "refs/heads/main",
        lastPush: NOW,
        objectFormat: "sha1" as const,
      }));
    },
    async listRefs() {
      return {
        refs: [{ name: "refs/heads/main", objectId: SHA }],
        defaultBranch: "refs/heads/main",
      };
    },
    async listCommits() {
      return { commits, nextPageToken: "" };
    },
    async listTree() {
      return {
        entries: files.map((file) => ({
          path: file.path,
          kind: "blob" as const,
          objectId: file.objectId,
        })),
        truncated: false,
      };
    },
    async getObject(_key: string, objectId: string) {
      const data = blobs.get(objectId);
      if (!data) throw new EnrouteError(5, "no such object");
      return { header: { kind: "blob" as const, size: data.length }, data };
    },
    async diffCommit() {
      return { changes: [], truncated: false };
    },
    async findMergeBases() {
      return { baseCommitIds: [SHA], exhausted: false };
    },
    async createCommit() {
      return { commitId: SHA, treeId: TREE };
    },
    async updateRefs() {
      return [];
    },
    async isAncestor() {
      return true;
    },
    async deleteRepository() {},
    async createRepository(input: { key: string }) {
      return {
        key: input.key,
        defaultBranch: "refs/heads/main",
        lastPush: NOW,
        objectFormat: "sha1" as const,
      };
    },
    close() {},
  } as unknown as EnrouteClient;
}

function registryOf(keys: string[]): RepositoryRegistry {
  const set = new Set(keys);
  return {
    ready: () => true,
    has: (key) => set.has(key),
    keys: () => keys,
    refresh: async () => {},
    start: () => {},
    stop: () => {},
    noteCreated: (key) => {
      set.add(key);
      keys.push(key);
    },
    noteDeleted: (key) => {
      set.delete(key);
      const at = keys.indexOf(key);
      if (at !== -1) keys.splice(at, 1);
    },
    lastError: () => undefined,
  };
}

// ---------------------------------------------------------------------------
// Measurement

interface Scenario {
  name: string;
  /** A request path, or a function for a read that is not an HTTP route. */
  run: () => Promise<{ status: number; detail: string }>;
  /** One sample only: the read is cold by definition and cannot be repeated. */
  cold?: boolean;
}

/** A usage store that allows every request, so the harness measures routes, not budgets. */
function unlimitedUsage(): ApiUsageStore {
  const answered = (input: { limit: number; now: number; windowSeconds: number }, used: number) => {
    const start = windowStart(input.now, input.windowSeconds);
    return {
      limit: input.limit,
      used,
      remaining: input.limit - used,
      reset: start + input.windowSeconds,
      windowStart: start,
      allowed: true,
    };
  };
  return {
    async charge(input) {
      return answered(input, 1);
    },
    async peek(input) {
      return answered(input, 0);
    },
  };
}

const TOKEN_SECRET = "bench-secret";
const TOKEN = mintToken(
  {
    sub: "user-1",
    login: "octocat",
    name: "Octo Cat",
    groups: ["korrekt:bench:write"],
    exp: NOW + 86_400,
    iat: NOW,
    jti: "bench-token",
  },
  TOKEN_SECRET,
);

function request(
  app: ReturnType<typeof createApp>,
  path: string,
): () => Promise<{ status: number; detail: string }> {
  return async () => {
    const response = await app.request(path, {
      headers: { authorization: `Bearer ${TOKEN}` },
    });
    const text = await response.text();
    let detail = "";
    if (response.ok) {
      try {
        const body = JSON.parse(text) as { total_count?: number; items?: unknown[] };
        if (typeof body.total_count === "number") detail = `${body.total_count} matched`;
        else if (Array.isArray(body.items)) detail = `${body.items.length} items`;
        else if (Array.isArray(body)) detail = `${body.length} items`;
      } catch {
        detail = `${text.length} bytes`;
      }
    }
    return { status: response.status, detail };
  };
}

function percentile(samples: number[], p: number): number {
  if (samples.length === 0) return 0;
  const sorted = [...samples].sort((left, right) => left - right);
  if (sorted.length === 1) return sorted[0] as number;
  const rank = (p / 100) * (sorted.length - 1);
  const low = Math.floor(rank);
  const high = Math.ceil(rank);
  const value =
    (sorted[low] as number) + ((sorted[high] as number) - (sorted[low] as number)) * (rank - low);
  return value;
}

interface Result {
  name: string;
  samples: number[];
  limited: boolean;
  n: number;
  p50: number;
  p95: number;
  p99: number;
  max: number;
  detail: string;
  cold: boolean;
}

async function measure(scenario: Scenario, options: Options): Promise<Result> {
  const samples: number[] = [];
  let detail = "";
  let limited = false;
  const total = scenario.cold ? 1 : options.iterations;
  const warmup = scenario.cold ? 0 : options.warmup;

  for (let index = 0; index < warmup; index += 1) {
    const at = performance.now();
    const answer = await scenario.run();
    if (answer.status !== 200) throw new Error(`${scenario.name}: ${answer.status}`);
    // A slow route costs minutes per call. A second warmup would double the run and
    // tell a reader nothing; one is enough to include the first-read cost honestly.
    if (performance.now() - at > options.maxSampleMs / 2) break;
  }

  const started = performance.now();
  for (let index = 0; index < total; index += 1) {
    const at = performance.now();
    const answer = await scenario.run();
    const elapsed = performance.now() - at;
    if (answer.status !== 200) throw new Error(`${scenario.name}: HTTP ${answer.status}`);
    detail = answer.detail;
    samples.push(elapsed);
    // One request this slow is the finding. Five would take an hour and change no
    // decision; `n` in the table says how many samples back the percentiles.
    if (!scenario.cold && elapsed > options.maxSampleMs) {
      limited = true;
      break;
    }
    if (!scenario.cold && samples.length >= 5 && performance.now() - started > options.budgetMs) {
      limited = true;
      break;
    }
  }

  return {
    name: scenario.name,
    samples,
    limited,
    n: samples.length,
    p50: percentile(samples, 50),
    p95: percentile(samples, 95),
    p99: percentile(samples, 99),
    max: Math.max(...samples),
    detail,
    cold: scenario.cold === true,
  };
}

function round(value: number): number {
  return Math.round(value * 10) / 10;
}

function printTable(
  results: Result[],
  fixture: string,
  sqliteVersion: string,
  options: Options,
): void {
  const cpu = cpus()[0];
  console.log("");
  console.log("Korrekt volume benchmark");
  console.log(
    `machine: ${type()} ${process.arch} ${cpu?.model ?? "unknown CPU"} ` +
      `${cpus().length} CPU, ${(totalmem() / 1024 ** 3).toFixed(1)} GiB`,
  );
  console.log(`runtime: bun ${Bun.version}, sqlite ${sqliteVersion} (bun:sqlite, in process)`);
  console.log(`fixture: ${fixture}`);
  console.log(
    `samples: ${options.iterations} per scenario, ${options.warmup} warmup, ` +
      `${options.budgetMs} ms budget (minimum 5)`,
  );
  console.log("");
  console.log("scenario             n     p50 ms   p95 ms   p99 ms    max ms  result");
  console.log("-------------------  ---  --------  -------  --------  -------  ----------------");
  for (const result of results) {
    const name = result.cold ? `${result.name}*` : result.limited ? `${result.name}!` : result.name;
    console.log(
      `${name.padEnd(19)}  ${String(result.n).padStart(3)}  ` +
        `${round(result.p50).toFixed(1).padStart(8)}  ` +
        `${round(result.p95).toFixed(1).padStart(7)}  ` +
        `${round(result.p99).toFixed(1).padStart(8)}  ` +
        `${round(result.max).toFixed(1).padStart(7)}  ${result.detail}`,
    );
  }
  if (results.some((result) => result.cold)) {
    console.log("");
    console.log(
      "* cold: a single first read, never repeated; see docs/contributor/performance.md.",
    );
  }
}

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2));
  const directory = options.dir ?? mkdtempSync(join(tmpdir(), "korrekt-bench-"));
  mkdirSync(directory, { recursive: true });
  const databasePath = join(directory, "bench.sqlite");
  if (options.dir) {
    // `--dir` names a place to put the fixture, not a database to add to: a second run
    // must start from the same rows as the first, not collide with them.
    for (const suffix of ["", "-wal", "-shm"]) rmSync(databasePath + suffix, { force: true });
  }

  const driver = sqliteDriver(databasePath);
  let store: SqlStore | undefined;
  try {
    await seed(driver, options);
    store = await createSqlStore({
      driver,
      now: () => NOW,
      expectedVersion: EXPECTED_SCHEMA_VERSION,
      dataDir: directory,
    });

    const keys = Array.from({ length: options.repos - 1 }, (_, index) => {
      return `acme/repo-${String(index + 1).padStart(4, "0")}`;
    });
    keys.push(BIG);

    const deps: ApiDeps = {
      enroute: fakeEnroute(keys),
      store,
      registry: registryOf(keys),
      publicUrl: "http://github.localhost",
      apiBaseUrl: "http://github.localhost/api/v3",
      ghesVersion: "3.13.0",
      tokenSecret: TOKEN_SECRET,
      now: () => NOW,
      // The budget is measured by its own tests. With the fixture's frozen clock a fixed
      // window never rolls, so 0069's thirty-a-minute search bucket would refuse the
      // thirty-first search sample and the run would stop with a 429 that says nothing
      // about the route being measured.
      usage: unlimitedUsage(),
    };

    const app = createApp({
      hooksUrl: "http://app:3000/api/enroute/hooks",
      getHookPublicKey: () => undefined,
      now: () => NOW,
      authorize: { tokenSecret: TOKEN_SECRET },
      api: { deps, apiHost: "api.github.localhost", publicUrl: "http://github.localhost" },
    });

    const big = store.repo(BIG);
    const scenarios: Scenario[] = [
      {
        name: "issue-list",
        run: request(app, `/api/v3/repos/${BIG}/issues?state=all&per_page=100&page=1`),
      },
      {
        name: "issue-list-deep",
        run: request(app, `/api/v3/repos/${BIG}/issues?state=all&per_page=100&page=1000`),
      },
      {
        name: "issue-search",
        run: request(app, `/api/v3/search/issues?q=needle+repo:${BIG}&per_page=30`),
      },
      {
        name: "code-search",
        run: request(app, "/api/v3/search/code?q=needle"),
      },
      {
        name: "commit-search",
        run: request(app, "/api/v3/search/commits?q=needle"),
      },
      {
        name: "notifications",
        run: request(app, "/api/v3/notifications?per_page=50"),
      },
      {
        name: "repos",
        run: request(app, "/api/v3/repositories?per_page=100"),
      },
      {
        name: "projection-load",
        // The SQL store has no projection (0007). This is the read the old projection
        // would have answered from memory — the whole review state of the big repository
        // — which is exactly what the scanning search pays on every request.
        cold: true,
        run: async () => {
          const issues = await big.issues.list();
          const comments = await big.comments.list();
          const pulls = await big.pulls.list();
          return {
            status: 200,
            detail: `${issues.length + comments.length + pulls.length} records decoded`,
          };
        },
      },
    ];

    const chosen = options.only
      ? scenarios.filter((scenario) => options.only?.has(scenario.name))
      : scenarios;
    if (chosen.length === 0) {
      throw new Error(`no scenario matched --only ${[...(options.only ?? [])].join(",")}`);
    }

    const results: Result[] = [];
    for (const scenario of chosen) {
      const result = await measure(scenario, options);
      results.push(result);
      if (!options.json) {
        console.error(`  ${scenario.name}: ${result.n} sample(s), p95 ${round(result.p95)} ms`);
      }
    }

    const sqlite = await driver.query<{ version: string }>("SELECT sqlite_version() AS version");
    const sqliteVersion = sqlite[0]?.version ?? "unknown";
    const fixture =
      `${options.repos.toLocaleString("en-US")} repositories, ` +
      `${options.issues.toLocaleString("en-US")} issues in ${BIG}, ` +
      `${options.comments.toLocaleString("en-US")} comments, ` +
      `${options.pulls.toLocaleString("en-US")} pulls, ` +
      `${options.notifications.toLocaleString("en-US")} notifications`;

    if (options.json) {
      console.log(
        JSON.stringify(
          {
            generatedAt: new Date().toISOString(),
            machine: {
              platform: type(),
              arch: process.arch,
              cpu: cpus()[0]?.model ?? "unknown",
              cpus: cpus().length,
              memoryGiB: Math.round((totalmem() / 1024 ** 3) * 10) / 10,
            },
            runtime: { bun: Bun.version, sqlite: sqliteVersion, driver: "bun:sqlite" },
            fixture: {
              repositories: options.repos,
              issues: options.issues,
              comments: options.comments,
              pulls: options.pulls,
              notifications: options.notifications,
            },
            iterations: options.iterations,
            warmup: options.warmup,
            scenarios: results.map((result) => ({
              name: result.name,
              n: result.n,
              limited: result.limited,
              p50: round(result.p50),
              p95: round(result.p95),
              p99: round(result.p99),
              max: round(result.max),
              detail: result.detail,
              cold: result.cold,
            })),
          },
          null,
          2,
        ),
      );
    } else {
      printTable(results, fixture, sqliteVersion, options);
    }

    if (options.keep) {
      console.error(`database kept at ${databasePath} (${statSync(databasePath).size} bytes)`);
    }
  } finally {
    store?.close();
    driver.close();
    if (!options.keep && !options.dir) rmSync(directory, { recursive: true, force: true });
  }
}

await main();
