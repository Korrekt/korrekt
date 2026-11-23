import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { FetchFromRemoteInput } from "../src/enroute/api/client";
import { AuthorMapError, loadAuthorMap, type AuthorMap } from "../src/import/authors";
import { createImportLedger, type ImportLedger } from "../src/import/ledger";
import { runImport, type ImportEnroute, type ImportReport } from "../src/import/run";
import {
  apiBaseFrom,
  createSourceClient,
  gitUrlFrom,
  repositoryBaseFrom,
  type FetchLike,
} from "../src/import/source";
import type {
  SourceClient,
  SourceComment,
  SourceIssue,
  SourceLabel,
  SourceMilestone,
  SourcePull,
  SourceRepository,
  SourceReview,
  SourceReviewComment,
} from "../src/import/source";
import { EXPECTED_SCHEMA_VERSION } from "../src/store/schema";
import { loadMigrations, migrate } from "../src/store/migrate";
import { sqliteDriver } from "../src/store/sql";
import { createSqlStore, type SqlStore } from "../src/store/sql-store";
import type { Store } from "../src/store/types";

const NOW = 1_700_000_000;
const SOURCE = "https://git.example.com/api/v1";
const SOURCE_REPO = "https://git.example.com/acme/widgets";
const KEY = "acme/widgets";

const dirs: string[] = [];
const closers: Array<() => void> = [];

afterEach(() => {
  for (const close of closers.splice(0)) close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

interface Fixture {
  repository: SourceRepository;
  labels: SourceLabel[];
  milestones: SourceMilestone[];
  issues: SourceIssue[];
  comments: Map<number, SourceComment[]>;
  pulls: SourcePull[];
  reviews: Map<number, SourceReview[]>;
  reviewComments: Map<number, SourceReviewComment[]>;
}

function fixture(): Fixture {
  return {
    repository: {
      fullName: KEY,
      owner: "acme",
      name: "widgets",
      description: "Widgets, imported",
      private: false,
      defaultBranch: "main",
      createdAt: 900,
      updatedAt: 950,
    },
    labels: [
      { id: "10", name: "bug", color: "#d73a4a", description: "Something is wrong" },
      { id: "11", name: "docs", color: "0075ca", description: "" },
    ],
    milestones: [
      {
        id: "20",
        number: 1,
        title: "v1",
        description: "First release",
        state: "closed",
        dueOn: 1300,
        createdAt: 950,
        updatedAt: 1300,
        creator: { login: "alice" },
      },
    ],
    issues: [
      {
        id: "1001",
        number: 1,
        title: "Closed but not forgotten",
        body: "Imported with its close time.",
        state: "closed",
        createdAt: 1000,
        updatedAt: 1500,
        closedAt: 1400,
        author: { login: "alice" },
        labels: ["bug"],
        milestone: 1,
        assignees: [{ login: "bob" }],
      },
      {
        id: "1002",
        number: 2,
        title: "Written by somebody we cannot map",
        body: "",
        state: "open",
        createdAt: 1100,
        updatedAt: 1100,
        author: { login: "ghost" },
        labels: [],
        assignees: [],
      },
    ],
    comments: new Map([
      [
        1,
        [
          {
            id: "101",
            body: "A real comment",
            createdAt: 1200,
            updatedAt: 1200,
            author: { login: "bob" },
          },
          {
            id: "102",
            body: "A comment from the unmapped account",
            createdAt: 1210,
            author: { login: "ghost" },
          },
        ],
      ],
      [
        3,
        [
          {
            id: "103",
            body: "Conversation on the pull",
            createdAt: 1250,
            updatedAt: 1250,
            author: { login: "bob" },
          },
        ],
      ],
    ]),
    pulls: [
      {
        id: "1003",
        number: 3,
        title: "Merge the widget",
        body: "Imported as merged.",
        state: "closed",
        createdAt: 1200,
        updatedAt: 1600,
        closedAt: 1600,
        author: { login: "bob" },
        labels: ["bug"],
        assignees: [],
        draft: false,
        headRef: "feature/widget",
        headSha: "a".repeat(40),
        baseRef: "main",
        baseSha: "b".repeat(40),
        merged: true,
        mergedAt: 1600,
        mergedBy: { login: "alice" },
        mergeCommit: "c".repeat(40),
        requestedReviewers: [{ login: "alice" }],
      },
    ],
    reviews: new Map([
      [
        3,
        [
          {
            id: "201",
            state: "approved",
            body: "Looks right",
            commitId: "a".repeat(40),
            submittedAt: 1580,
            author: { login: "alice" },
          },
        ],
      ],
    ]),
    reviewComments: new Map([
      [
        3,
        [
          {
            id: "301",
            body: "Could be simpler",
            path: "src/widget.ts",
            line: 12,
            side: "RIGHT",
            createdAt: 1570,
            reviewId: "201",
            author: { login: "alice" },
          },
        ],
      ],
    ]),
  };
}

function fakeSource(data: Fixture): SourceClient {
  return {
    apiBase: SOURCE,
    async repository() {
      return data.repository;
    },
    async labels() {
      return data.labels;
    },
    async milestones() {
      return data.milestones;
    },
    async issues() {
      return data.issues;
    },
    async pulls() {
      return data.pulls;
    },
    async comments(number) {
      return data.comments.get(number) ?? [];
    },
    async reviews(number) {
      return data.reviews.get(number) ?? [];
    },
    async reviewComments(number) {
      return data.reviewComments.get(number) ?? [];
    },
  };
}

function fakeEnroute(): ImportEnroute & {
  created: { key: string; defaultBranch?: string }[];
  fetches: FetchFromRemoteInput[];
} {
  return {
    created: [],
    fetches: [],
    async createRepository(input) {
      this.created.push(input);
      return { key: input.key, defaultBranch: input.defaultBranch, objectFormat: "sha1" };
    },
    async getRepository(key) {
      return this.created.some((entry) => entry.key === key) ? { key } : undefined;
    },
    async fetchFromRemote(input) {
      this.fetches.push(input);
      return [{ ref: "refs/heads/main", status: "STATUS_UPDATED" }];
    },
  };
}

const AUTHORS: AuthorMap = new Map([
  ["alice", "alice"],
  ["bob", "bob"],
]);

interface Harness {
  store: SqlStore;
  ledger: ImportLedger;
  data: Fixture;
  source: SourceClient;
  enroute: ReturnType<typeof fakeEnroute>;
}

async function harness(): Promise<Harness> {
  const dir = mkdtempSync(join(tmpdir(), "korrekt-import-"));
  dirs.push(dir);
  const driver = sqliteDriver();
  await migrate({
    driver,
    owner: "test",
    now: NOW,
    expectedVersion: EXPECTED_SCHEMA_VERSION,
    migrations: loadMigrations(),
    waitMs: 100,
  });
  const store = await createSqlStore({ driver, now: () => NOW, dataDir: dir });
  closers.push(() => store.close());
  // The target owner must be an account or a group before anything is created. Tests
  // that need the other cases remove this row or add a group.
  await store.users.put({ id: "acme", version: 1, login: "acme", updatedAt: NOW }, 0);
  const data = fixture();
  return {
    store,
    ledger: createImportLedger(driver),
    data,
    source: fakeSource(data),
    enroute: fakeEnroute(),
  };
}

async function run(harness: Harness, dryRun = false): Promise<ImportReport> {
  return await runImport({
    source: harness.source,
    store: harness.store as Store,
    ledger: harness.ledger,
    enroute: harness.enroute,
    authors: AUTHORS,
    ...(dryRun ? { dryRun: true } : {}),
    now: () => NOW,
    gitCredentials: { username: "x-access-token", password: "token" },
  });
}

async function snapshot(store: SqlStore): Promise<string> {
  const repo = store.repo(KEY);
  return JSON.stringify({
    meta: await store.repositories.get(KEY),
    labels: await repo.labels.list(),
    milestones: await repo.milestones.list(),
    issues: await repo.issues.list(),
    comments: await repo.comments.list(),
    pulls: await repo.pulls.list(),
    reviews: await repo.reviews.list(),
    reviewComments: await repo.reviewComments.list(),
  });
}

describe("import (0068)", () => {
  test("a dry run writes nothing and names the authors it cannot map", async () => {
    const h = await harness();
    const report = await run(h, true);

    expect(report.repository).toBe("would-create");
    expect(report.tallies.label.imported).toBe(2);
    expect(report.tallies.milestone.imported).toBe(1);
    expect(report.tallies.issue.imported).toBe(1);
    expect(report.tallies.issue.skipped).toBe(1);
    expect(report.tallies.comment.imported).toBe(2);
    expect(report.tallies.pull.imported).toBe(1);
    expect(report.tallies.review.imported).toBe(1);
    expect(report.tallies["review-comment"].imported).toBe(1);

    expect((await h.ledger.entries(SOURCE_REPO)).size).toBe(0);
    expect(await h.store.repositories.get(KEY)).toBeUndefined();
    const repo = h.store.repo(KEY);
    expect(await repo.labels.size()).toBe(0);
    expect(await repo.milestones.size()).toBe(0);
    expect(await repo.issues.size()).toBe(0);
    expect(await repo.comments.size()).toBe(0);
    expect(await repo.pulls.size()).toBe(0);
    expect(await repo.reviews.size()).toBe(0);
    expect(await repo.reviewComments.size()).toBe(0);
    expect(await repo.counters.size()).toBe(0);
    expect(await h.store.audit.size()).toBe(0);
    expect(h.enroute.created).toEqual([]);
    expect(h.enroute.fetches).toEqual([]);

    expect(report.unmappedAuthors.map((author) => author.login)).toEqual(["ghost"]);
    expect(report.unmappedAuthors[0]?.records).toBeGreaterThan(0);

    expect(report.wouldCreate).toContainEqual({ type: "label", id: "10", label: 'label "bug"' });
    expect(report.wouldCreate).toContainEqual({ type: "issue", id: "1001", label: "issue #1" });
    expect(report.wouldCreate).toContainEqual({ type: "pull", id: "1003", label: "pull #3" });
    expect(report.wouldCreate.some((record) => record.id === "1002")).toBe(false);
  });

  test("the first run imports labels, milestones, issues, comments and reviews", async () => {
    const h = await harness();
    const report = await run(h);

    expect(report.repository).toBe("created");
    expect(report.wouldCreate).toEqual([]);
    expect(h.enroute.created).toEqual([{ key: KEY, defaultBranch: "refs/heads/main" }]);
    expect(h.enroute.fetches).toHaveLength(1);
    expect(h.enroute.fetches[0]).toMatchObject({
      key: KEY,
      upstream: "https://git.example.com/acme/widgets.git",
      prefixes: ["refs/heads/", "refs/tags/"],
      credentials: { username: "x-access-token", password: "token" },
    });

    const meta = await h.store.repositories.get(KEY);
    expect(meta).toMatchObject({
      key: KEY,
      description: "Widgets, imported",
      private: false,
      defaultBranch: "main",
      createdAt: 900,
      createdBy: { login: "import" },
    });
    expect(await h.store.repo(KEY).protections.get("refs/heads/main")).toMatchObject({
      allowDirectPush: false,
      requiredApprovals: 0,
    });

    const repo = h.store.repo(KEY);
    const labels = await repo.labels.list();
    expect(labels.map((label) => label.name).sort()).toEqual(["bug", "docs"]);
    expect(labels.find((label) => label.name === "bug")).toMatchObject({
      color: "d73a4a",
      description: "Something is wrong",
    });

    expect(await repo.milestones.get("1")).toMatchObject({
      number: 1,
      title: "v1",
      state: "closed",
      dueOn: 1300,
      creator: { login: "alice" },
    });

    expect(await repo.issues.get("1")).toMatchObject({
      number: 1,
      title: "Closed but not forgotten",
      state: "closed",
      closedAt: 1400,
      createdAt: 1000,
      updatedAt: 1500,
      labels: ["bug"],
      milestone: 1,
      assignees: ["bob"],
      commentCount: 1,
      author: { login: "alice" },
    });
    expect(await repo.issues.get("2")).toBeUndefined();

    const comments = await repo.comments.list();
    const issueComment = comments.find((comment) => comment.subjectType === "issue");
    expect(issueComment).toMatchObject({
      subjectNumber: 1,
      body: "A real comment",
      createdAt: 1200,
      author: { login: "bob" },
    });
    expect(comments.filter((comment) => comment.subjectType === "pull")).toHaveLength(1);

    const pulls = await repo.pulls.list();
    expect(pulls).toHaveLength(1);
    expect(pulls[0]).toMatchObject({
      number: 3,
      state: "merged",
      headRef: "feature/widget",
      headSha: "a".repeat(40),
      baseRef: "main",
      baseSha: "b".repeat(40),
      mergedAt: 1600,
      mergedBy: { login: "alice" },
      mergeCommit: "c".repeat(40),
      labels: ["bug"],
      requestedReviewers: ["alice"],
      author: { login: "bob" },
    });

    const reviews = await repo.reviews.list();
    expect(reviews).toHaveLength(1);
    expect(reviews[0]).toMatchObject({
      pullNumber: 3,
      state: "approved",
      commitId: "a".repeat(40),
      submittedAt: 1580,
      author: { login: "alice" },
    });

    const reviewComments = await repo.reviewComments.list();
    expect(reviewComments).toHaveLength(1);
    expect(reviewComments[0]).toMatchObject({
      pullNumber: 3,
      path: "src/widget.ts",
      line: 12,
      side: "RIGHT",
      reviewId: reviews[0]?.id,
    });

    // Imported numbers are preserved and the next allocation must not reuse one.
    expect((await repo.counters.get("issue"))?.next).toBeGreaterThan(3);
    expect((await repo.counters.get("milestone"))?.next).toBeGreaterThan(1);
    expect(report.tallies.issue.skipped).toBe(1);
    expect(report.missingAccounts).toEqual(["alice", "bob"]);

    // 0038: the record and its audit entry are one write, so every imported record is
    // represented in the audit log as well as the ledger.
    const audits = await h.store.audit.list();
    expect(audits.some((entry) => entry.action === "import.repository")).toBe(true);
    expect(audits.filter((entry) => entry.action === "import.record").length).toBeGreaterThan(8);
  });

  test("a second run imports nothing again", async () => {
    const h = await harness();
    await run(h);
    const before = await snapshot(h.store);
    const ledgerBefore = (await h.ledger.entries(SOURCE_REPO)).size;

    const second = await run(h);
    expect(second.repository).toBe("exists");
    expect(await snapshot(h.store)).toBe(before);
    expect((await h.ledger.entries(SOURCE_REPO)).size).toBe(ledgerBefore);
    for (const tally of Object.values(second.tallies)) {
      expect(tally.imported).toBe(0);
      expect(tally.failed).toBe(0);
    }
    expect(second.tallies.issue.existing).toBe(1);
    expect(h.enroute.created).toHaveLength(1);
    // A completed fetch is not repeated: a rerun must not rewind branches pushed since.
    expect(h.enroute.fetches).toHaveLength(1);
  });

  test("a changed record on the source does not overwrite the imported one", async () => {
    const h = await harness();
    await run(h);

    const sourceIssue = h.data.issues[0]!;
    sourceIssue.title = "Edited upstream after the import";
    sourceIssue.body = "This must not be written here.";
    sourceIssue.updatedAt = 1_800;

    const second = await run(h);
    const stored = await h.store.repo(KEY).issues.get("1");
    expect(stored?.title).toBe("Closed but not forgotten");
    expect(stored?.body).toBe("Imported with its close time.");
    expect(stored?.updatedAt).toBe(1500);
    expect(second.changed).toContainEqual({ type: "issue", id: "1001" });
    expect(second.tallies.issue.existing).toBe(1);
  });

  test("an unmapped author is reported and no account is invented", async () => {
    const h = await harness();
    const report = await run(h);

    expect(report.unmappedAuthors.find((author) => author.login === "ghost")?.records).toBe(2);
    expect(await h.store.repo(KEY).issues.get("2")).toBeUndefined();
    expect(await h.store.users.get("ghost")).toBeUndefined();
    expect(await h.store.users.get("import")).toBeUndefined();

    const skipped = report.skipped.filter((record) => record.id === "1002" || record.id === "102");
    expect(skipped).toHaveLength(2);
    expect(skipped.every((record) => /no entry in --users/.test(record.reason))).toBe(true);

    const comments = await h.store.repo(KEY).comments.list();
    expect(comments.some((comment) => comment.body.includes("unmapped account"))).toBe(false);
  });

  test("a closed issue keeps its close time", async () => {
    const h = await harness();
    await run(h);
    const issue = await h.store.repo(KEY).issues.get("1");
    expect(issue?.state).toBe("closed");
    expect(issue?.closedAt).toBe(1400);
  });

  test("a pull keeps its head, base and state", async () => {
    const h = await harness();
    await run(h);
    const pull = await h.store.repo(KEY).pulls.get("3");
    expect(pull).toMatchObject({
      state: "merged",
      headRef: "feature/widget",
      headSha: "a".repeat(40),
      baseRef: "main",
      baseSha: "b".repeat(40),
      mergedAt: 1600,
      closedAt: 1600,
    });
  });

  test("an owner that is an account passes", async () => {
    const h = await harness();
    const report = await run(h);
    expect(report.repository).toBe("created");
    expect(await h.store.repositories.get(KEY)).toBeTruthy();
  });

  test("an owner that is a group passes", async () => {
    const h = await harness();
    await h.store.users.delete("acme");
    await h.store.groups.put(
      {
        id: "acme",
        version: 1,
        key: "acme",
        name: "Acme",
        description: "",
        createdAt: NOW,
        createdBy: { sub: "seed", login: "seed" },
      },
      0,
    );

    const report = await run(h);
    expect(report.repository).toBe("created");
    expect(await h.store.repositories.get(KEY)).toBeTruthy();
  });

  test("an owner that is neither fails before any write, dry run included", async () => {
    const h = await harness();
    await h.store.users.delete("acme");

    for (const dryRun of [false, true]) {
      await expect(run(h, dryRun)).rejects.toThrow(/no account or group named "acme"/);

      expect(await h.store.repositories.get(KEY)).toBeUndefined();
      expect((await h.ledger.entries(SOURCE_REPO)).size).toBe(0);
      const repo = h.store.repo(KEY);
      expect(await repo.labels.size()).toBe(0);
      expect(await repo.issues.size()).toBe(0);
      expect(await repo.pulls.size()).toBe(0);
      expect(await h.store.audit.size()).toBe(0);
      expect(h.enroute.created).toEqual([]);
      expect(h.enroute.fetches).toEqual([]);
    }
  });

  test("a mapped login with no account is reported but does not fail the run", async () => {
    const h = await harness();
    const report = await run(h);

    expect(report.missingAccounts).toEqual(["alice", "bob"]);
    expect(await h.store.users.get("alice")).toBeUndefined();
    expect(await h.store.users.get("bob")).toBeUndefined();
    expect(await h.store.repo(KEY).issues.get("1")).toBeTruthy();
  });

  test("a pre-existing target issue is kept and does not receive the source's comments", async () => {
    const h = await harness();
    await h.store.repo(KEY).issues.put(
      {
        id: "1",
        version: 1,
        number: 1,
        title: "Already here, written by a person",
        body: "Not the source's issue.",
        state: "open",
        locked: false,
        author: { sub: "local", login: "carol" },
        assignees: [],
        labels: [],
        commentCount: 0,
        createdAt: 500,
        updatedAt: 500,
      },
      0,
    );

    const report = await run(h);
    const stored = await h.store.repo(KEY).issues.get("1");
    expect(stored?.title).toBe("Already here, written by a person");
    expect(stored?.author.login).toBe("carol");
    expect(report.preserved).toContainEqual({ type: "issue", id: "1001" });
    expect(report.notes.some((note) => note.includes("issue #1 was not imported"))).toBe(true);

    const comments = await h.store.repo(KEY).comments.list();
    expect(
      comments.some((comment) => comment.subjectType === "issue" && comment.subjectNumber === 1),
    ).toBe(false);
  });

  test("a failed fetch is retried, and a successful one is not repeated", async () => {
    const h = await harness();
    const succeed = h.enroute.fetchFromRemote;
    if (!succeed) throw new Error("the fake Enroute must fetch");
    let attempts = 0;
    const enroute: ImportEnroute = {
      ...h.enroute,
      async fetchFromRemote(input) {
        attempts += 1;
        if (attempts === 1) throw new Error("upstream unavailable");
        return await succeed.call(h.enroute, input);
      },
    };

    const first = await runImport({
      source: h.source,
      store: h.store,
      ledger: h.ledger,
      enroute,
      authors: AUTHORS,
      now: () => NOW,
    });
    expect(first.fetch).toBeUndefined();
    expect(first.failures.some((failure) => failure.type === "repository")).toBe(true);

    const second = await runImport({
      source: h.source,
      store: h.store,
      ledger: h.ledger,
      enroute,
      authors: AUTHORS,
      now: () => NOW,
    });
    expect(attempts).toBe(2);
    expect(second.fetch?.refs).toBe(1);

    // The second fetch wrote the refs ledger row, so a third run must not fetch again.
    const third = await runImport({
      source: h.source,
      store: h.store,
      ledger: h.ledger,
      enroute,
      authors: AUTHORS,
      now: () => NOW,
    });
    expect(attempts).toBe(2);
    expect(third.notes.some((note) => note.includes("not fetched again"))).toBe(true);
  });

  test("repairs a repository a crash left before its ledger row", async () => {
    const h = await harness();
    await h.store.repositories.put(
      {
        id: KEY,
        key: KEY,
        description: "Widgets, imported",
        private: false,
        archived: false,
        defaultBranch: "main",
        createdAt: 900,
        updatedAt: 950,
        createdBy: { sub: "import", login: "import", name: "Import" },
        version: 1,
      },
      0,
    );

    const report = await run(h);
    expect(report.repository).toBe("exists");
    expect(h.enroute.created).toHaveLength(0);
    expect(h.enroute.fetches).toHaveLength(1);
    const entries = await h.ledger.entries(SOURCE_REPO);
    expect(entries.has("repository:acme/widgets")).toBe(true);
    expect(await h.store.repo(KEY).protections.get("refs/heads/main")).toBeTruthy();
  });

  test("an interrupted run resumes: a ledgered issue still gets its missing comments", async () => {
    const h = await harness();
    // Simulate the crash-between-writes a real run can leave: the issue exists and is
    // ledgered, but its comment was never reached.
    h.data.comments.set(1, []);

    await run(h);
    const repo = h.store.repo(KEY);
    expect(await repo.comments.size()).toBe(1); // only the pull's conversation comment

    h.data.comments.set(1, [
      {
        id: "101",
        body: "A real comment",
        createdAt: 1200,
        updatedAt: 1200,
        author: { login: "bob" },
      },
    ]);
    const second = await run(h);
    expect(second.tallies.issue.existing).toBe(1);
    expect(second.tallies.comment.imported).toBe(1);
    expect((await repo.comments.list()).some((comment) => comment.body === "A real comment")).toBe(
      true,
    );
  });
});

describe("author map", () => {
  async function mapFile(body: string): Promise<string> {
    const dir = mkdtempSync(join(tmpdir(), "korrekt-import-authors-"));
    dirs.push(dir);
    const path = join(dir, "authors.json");
    await writeFile(path, body, "utf8");
    return path;
  }

  test("normalises keys and trims values so a login is matched case-insensitively", async () => {
    const map = await loadAuthorMap(
      await mapFile(JSON.stringify({ " Old-Bob ": " robert ", Alice: "alice" })),
    );
    expect(map.get("old-bob")).toBe("robert");
    expect(map.get("alice")).toBe("alice");
  });

  test("refuses a map that could silently mis-attribute somebody", async () => {
    await expect(loadAuthorMap(await mapFile("[]"))).rejects.toBeInstanceOf(AuthorMapError);
    await expect(
      loadAuthorMap(await mapFile(JSON.stringify({ alice: "" }))),
    ).rejects.toBeInstanceOf(AuthorMapError);
    await expect(
      loadAuthorMap(await mapFile(JSON.stringify({ alice: "../bob" }))),
    ).rejects.toBeInstanceOf(AuthorMapError);
    await expect(loadAuthorMap(await mapFile("not json"))).rejects.toBeInstanceOf(AuthorMapError);
  });
});

describe("source client", () => {
  test("resolves the API base each product uses", () => {
    expect(apiBaseFrom("https://git.example.com")).toBe("https://git.example.com/api/v1");
    expect(apiBaseFrom("https://git.example.com/")).toBe("https://git.example.com/api/v1");
    expect(apiBaseFrom("https://git.example.com/api/v1")).toBe("https://git.example.com/api/v1");
    expect(apiBaseFrom("https://github.example.com/api/v3")).toBe(
      "https://github.example.com/api/v3",
    );
    expect(apiBaseFrom("https://github.com/acme/widgets")).toBe("https://api.github.com");
    expect(apiBaseFrom("https://example.com/git")).toBe("https://example.com/git/api/v1");
    expect(gitUrlFrom("https://example.com/git/api/v1", "acme/widgets")).toBe(
      "https://example.com/git/acme/widgets.git",
    );
    expect(gitUrlFrom("https://api.github.com", "acme/widgets")).toBe(
      "https://github.com/acme/widgets.git",
    );
    expect(repositoryBaseFrom("https://git.example.com/api/v1", "acme/widgets")).toBe(
      "https://git.example.com/acme/widgets",
    );
    expect(repositoryBaseFrom("https://api.github.com", "acme/widgets")).toBe(
      "https://github.com/acme/widgets",
    );
  });

  test("follows a Link header when a server pages below the requested size", async () => {
    let calls = 0;
    const fetchImpl: FetchLike = async (url) => {
      calls += 1;
      const page = new URL(url).searchParams.get("page");
      if (page === "1") {
        return Response.json([{ id: 1, name: "one", color: "111111" }], {
          headers: {
            link: `<${url}&page=2>; rel="next", <${url}&page=2>; rel="last"`,
          },
        });
      }
      return Response.json([{ id: 2, name: "two", color: "222222" }]);
    };
    const client = createSourceClient({
      from: "https://git.example.com",
      token: "secret",
      repository: "acme/widgets",
      fetch: fetchImpl,
    });
    const labels = await client.labels();
    expect(labels.map((label) => label.name)).toEqual(["one", "two"]);
    expect(calls).toBe(2);
  });

  test("the real client and the importer agree on the wire", async () => {
    const server = Bun.serve({
      port: 0,
      fetch(request) {
        const path = new URL(request.url).pathname;
        const repo = "/api/v1/repos/acme/widgets";
        if (path === repo) {
          return Response.json({
            full_name: "acme/widgets",
            name: "widgets",
            owner: { login: "acme" },
            description: "Over HTTP",
            private: false,
            default_branch: "main",
            created_at: "2024-01-01T00:00:00Z",
            updated_at: "2024-01-02T00:00:00Z",
          });
        }
        if (path === `${repo}/labels`) {
          return Response.json([{ id: 1, name: "bug", color: "#ff0000", description: "" }]);
        }
        if (path === `${repo}/milestones` || path === `${repo}/pulls`) return Response.json([]);
        if (path === `${repo}/issues`) {
          return Response.json([
            {
              id: 1,
              number: 1,
              title: "From HTTP",
              body: "The source client and importer saw the same thing.",
              state: "open",
              created_at: "2024-01-03T00:00:00Z",
              updated_at: "2024-01-03T00:00:00Z",
              user: { login: "alice" },
              labels: [{ name: "bug" }],
              assignees: [],
            },
          ]);
        }
        if (path === `${repo}/issues/1/comments`) return Response.json([]);
        return new Response("not found", { status: 404 });
      },
    });

    try {
      const h = await harness();
      const source = createSourceClient({
        from: `http://127.0.0.1:${server.port}`,
        token: "secret",
        repository: "acme/widgets",
      });
      const report = await runImport({
        source,
        store: h.store,
        ledger: h.ledger,
        enroute: h.enroute,
        authors: AUTHORS,
        now: () => NOW,
      });

      expect(report.sourceApi).toBe(`http://127.0.0.1:${server.port}/api/v1`);
      expect(report.tallies.label.imported).toBe(1);
      expect(report.tallies.issue.imported).toBe(1);
      const issue = await h.store.repo(KEY).issues.get("1");
      expect(issue).toMatchObject({ title: "From HTTP", labels: ["bug"] });
      expect(await h.store.repo(KEY).labels.get("bug")).toMatchObject({ color: "ff0000" });
    } finally {
      await server.stop(true);
    }
  });

  test("sends the token, asks for both pagination dialects and normalises the answer", async () => {
    const calls: string[] = [];
    const fetchImpl: FetchLike = async (url, init) => {
      calls.push(url);
      expect(init.headers).toMatchObject({
        Authorization: "token secret",
        Accept: "application/json",
      });
      if (url.includes("/pulls?")) {
        return Response.json([
          {
            id: 7,
            number: 3,
            title: "A pull",
            body: null,
            state: "closed",
            created_at: "2024-01-01T00:00:00Z",
            merged_at: "2024-01-02T00:00:00Z",
            closed_at: "0001-01-01T00:00:00Z",
            user: { login: "bob" },
            labels: [{ name: "bug" }],
            head: { ref: "feature", sha: "a".repeat(40), repo: { full_name: "fork/widgets" } },
            base: { ref: "main", sha: "b".repeat(40) },
            requested_reviewers: [{ login: "alice" }],
          },
        ]);
      }
      return Response.json([]);
    };

    const client = createSourceClient({
      from: "https://git.example.com",
      token: "secret",
      repository: "acme/widgets",
      fetch: fetchImpl,
    });
    const pulls = await client.pulls();

    expect(pulls).toHaveLength(1);
    expect(pulls[0]).toMatchObject({
      number: 3,
      title: "A pull",
      body: "",
      state: "closed",
      merged: true,
      mergedAt: Math.floor(Date.parse("2024-01-02T00:00:00Z") / 1000),
      headRepo: "fork/widgets",
      headRef: "feature",
      headSha: "a".repeat(40),
      baseRef: "main",
      baseSha: "b".repeat(40),
      labels: ["bug"],
      requestedReviewers: [{ login: "alice" }],
    });
    // Forgejo's unset time is 0001-01-01T00:00:00Z; it must not become a close time.
    expect(pulls[0]?.closedAt).toBeUndefined();
    const asked = new URL(calls[0]!);
    expect(asked.pathname).toBe("/api/v1/repos/acme/widgets/pulls");
    expect(asked.searchParams.get("state")).toBe("all");
    expect(asked.searchParams.get("limit")).toBe("50");
    expect(asked.searchParams.get("per_page")).toBe("50");
  });
});
