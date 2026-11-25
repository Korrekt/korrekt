import { createApiV3 } from "../../src/api/v3";
import { closeLinkedIssues } from "../../src/api/v3/pulls";
import type { ApiDeps } from "../../src/api/v3/helpers";
import type { EnrouteClient } from "../../src/enroute/api/client";
import { mintToken } from "../../src/enroute/hooks/token";
import { findReferences, MAX_REFERENCES_PER_BODY } from "../../src/store/links";
import { loadMigrations, migrate } from "../../src/store/migrate";
import { EXPECTED_SCHEMA_VERSION } from "../../src/store/schema";
import { sqliteDriver } from "../../src/store/sql";
import { createSqlStore, type SqlStore } from "../../src/store/sql-store";
import type { CommentRecord, IssueRecord, PullRecord } from "../../src/store/types";

export const NOW = 1_700_000_000;

export const closers: Array<() => void> = [];

export function cleanup(): void {
  for (const close of closers.splice(0)) close();
}

export async function harness(): Promise<SqlStore> {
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
  return store;
}

export function issue(number: number, body: string, version = 1): IssueRecord {
  return {
    id: String(number),
    version,
    number,
    title: `Issue ${number}`,
    body,
    state: "open",
    locked: false,
    author: { sub: "user-1", login: "octocat" },
    assignees: [],
    labels: [],
    commentCount: 0,
    createdAt: NOW,
    updatedAt: NOW,
  };
}

export function pull(number: number, body: string, version = 1): PullRecord {
  return {
    id: String(number),
    version,
    number,
    title: `Pull ${number}`,
    body,
    state: "open",
    draft: false,
    author: { sub: "user-1", login: "octocat" },
    headRef: "feature",
    headSha: "a".repeat(40),
    baseRef: "main",
    baseSha: "b".repeat(40),
    createdAt: NOW,
    updatedAt: NOW,
  };
}

export function comment(
  id: string,
  subjectNumber: number,
  body: string,
  version = 1,
): CommentRecord {
  return {
    id,
    version,
    subjectType: "issue",
    subjectNumber,
    author: { sub: "user-1", login: "octocat" },
    body,
    createdAt: NOW,
    updatedAt: NOW,
  };
}
