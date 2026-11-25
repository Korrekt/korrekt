import { afterEach } from "bun:test";

import { type SqlDriver, type SqlParams } from "../../src/store/sql";
import type { CommentRecord, IssueRecord, PullRecord } from "../../src/store/types";

/**
 * The paged list paths against the scan they replace.
 *
 * `docs/contributor/performance.md` measured two list endpoints that read a whole
 * collection to answer one page. `listPage`/`count` narrow in SQL instead, and this file
 * is the proof that the answer did not change: every case below asks the same route twice,
 * once with a parameter SQL cannot express (`probe=scan`, which the route has always
 * ignored) so it takes the in-memory path, and compares the two response bodies as text.
 */

export const NOW = 1_700_000_000;
export const KEY = "acme/widgets";
export const OTHER = "acme/tools";

export const closers: Array<() => void> = [];

afterEach(() => {
  for (const close of closers.splice(0)) close();
});

export interface Seen {
  sql: string;
  params: SqlParams;
}

/** Records what the route asked the store for, so "it paged" is a fact and not a wish. */
export function recordingDriver(base: SqlDriver): SqlDriver & { seen: Seen[] } {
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
export function fullReads(driver: SqlDriver & { seen: Seen[] }, kind: string): number {
  return driver.seen.filter(
    ({ sql, params }) =>
      params[0] === kind &&
      sql.includes("SELECT id, version, doc") &&
      sql.includes("ORDER BY updated_at ASC, id ASC") &&
      !sql.includes("LIMIT") &&
      !sql.includes(" IN ("),
  ).length;
}

export function issue(index: number): IssueRecord {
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

export function pull(index: number): PullRecord {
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

export function comment(index: number, type: "issue" | "pull", number: number): CommentRecord {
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
