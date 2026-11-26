/**
 * One repository's collections, built on demand (0007).
 *
 * A repository key is the `scope` every query carries, so a repository's records never
 * meet another's without a join. The factory caches one `SqlRepoStore` per key.
 */

import { mkdirSync } from "node:fs";
import { join } from "node:path";

import type { ObjectStore } from "../objects";
import {
  commentTextIndex,
  issueTextIndex,
  pullTextIndex,
  reviewCommentTextIndex,
} from "../search-index";
import type { TextIndexer } from "../search-index";
import type { SqlDriver } from "../sql";
import { SqlCollection } from "../sql-collection";
import type { AsyncCollection, LinkRow, SearchDocument } from "../sql-collection";
import type {
  ArtifactRecord,
  CheckRunRecord,
  CommentRecord,
  CounterRecord,
  DependencyRecord,
  IssueLink,
  IssueRecord,
  JobRecord,
  LabelRecord,
  MergeQueueRecord,
  MilestoneRecord,
  ProjectCardRecord,
  ProjectRecord,
  ProtectionRecord,
  PullRecord,
  ReactionRecord,
  ReleaseRecord,
  ReviewCommentRecord,
  ReviewRecord,
  RunRecord,
  StarRecord,
  StatusRecord,
  Versioned,
  WatchRecord,
  WebhookDeliveryRecord,
  WebhookRecord,
} from "../types";
import { COUNTER_KIND, SqlCounters } from "./counters";
import { parentCollection } from "./issue-parents";
import { issueSearch, pullSearch, referenceRows, repoDir, repositorySearch } from "./documents";
import type { AllocateKind, SqlRepoStore } from "./types";

export interface SqlRepoFactoryOptions {
  driver: SqlDriver;
  now: () => number;
  dataDir: string;
  objects: ObjectStore;
  repos: Map<string, SqlRepoStore>;
}

export function createSqlRepoFactory(input: SqlRepoFactoryOptions): (key: string) => SqlRepoStore {
  const { driver, now, dataDir, objects, repos } = input;

  return function repo(key: string): SqlRepoStore {
    const existing = repos.get(key);
    if (existing) return existing;

    const dir = repoDir(dataDir, key);
    const scoped = <T extends Versioned>(
      kind: string,
      search?: (record: T) => SearchDocument | undefined,
      links?: (record: T) => LinkRow[],
      textIndex?: TextIndexer<T>,
    ): AsyncCollection<T> =>
      new SqlCollection<T>({
        driver,
        kind,
        scope: key,
        now,
        ...(search ? { search } : {}),
        ...(links ? { links } : {}),
        ...(textIndex ? { textIndex } : {}),
      });

    const counters = new SqlCounters(driver, key);

    /**
     * Resolve record numbers in this repository to the metadata a link row draws. One
     * query for a batch: a cross-repository reader resolves each target repository once,
     * not one round trip per reference (0090).
     */
    async function resolveLinks(
      numbers: readonly number[],
    ): Promise<
      Map<number, { kind: "issue" | "pull"; title: string; state: string; draft?: boolean }>
    > {
      const resolved = new Map<
        number,
        { kind: "issue" | "pull"; title: string; state: string; draft?: boolean }
      >();
      const unique = [...new Set(numbers)];
      if (unique.length === 0) return resolved;

      const ids = unique.map(String);
      const found = await driver.query<{ kind: string; doc: string }>(
        `SELECT kind, doc FROM records
        WHERE scope = ? AND kind IN ('issues', 'pulls')
          AND id IN (${ids.map(() => "?").join(", ")})`,
        [key, ...ids],
        "weak",
      );
      for (const row of found) {
        try {
          const doc = JSON.parse(row.doc) as {
            number: number;
            title: string;
            state: string;
            draft?: boolean;
          };
          resolved.set(Number(doc.number), {
            kind: row.kind === "pulls" ? "pull" : "issue",
            title: doc.title,
            state: doc.state,
            ...(doc.draft ? { draft: true } : {}),
          });
        } catch {
          // A record that will not parse is not a link target. Its own pane reports the
          // corruption; a reference to it does not repeat the error.
        }
      }
      return resolved;
    }

    const state: SqlRepoStore = {
      key,
      objects,
      issues: scoped<IssueRecord>(
        "issues",
        issueSearch,
        // A title is the record's own text too: `Fixes #12` there is as deliberate as in
        // the body, and a reference in it is drawn the same way.
        (issue) => referenceRows(`${issue.title}\n${issue.body}`, issue.number),
        issueTextIndex(key),
      ),
      comments: scoped<CommentRecord>(
        "comments",
        undefined,
        (comment) => referenceRows(comment.body, comment.subjectNumber),
        commentTextIndex(key),
      ),
      pulls: scoped<PullRecord>(
        "pulls",
        pullSearch,
        (pull) => referenceRows(`${pull.title}\n${pull.body}`, pull.number),
        pullTextIndex(key),
      ),
      reactions: scoped<ReactionRecord>("reactions"),
      dependencies: scoped<DependencyRecord>("dependencies"),
      issueParents: parentCollection(scoped),
      projects: scoped<ProjectRecord>("projects"),
      projectCards: scoped<ProjectCardRecord>("projectCards"),
      reviews: scoped<ReviewRecord>("reviews"),
      reviewComments: scoped<ReviewCommentRecord>(
        "reviewComments",
        undefined,
        undefined,
        reviewCommentTextIndex(key),
      ),
      labels: scoped<LabelRecord>("labels"),
      milestones: scoped<MilestoneRecord>("milestones"),
      protections: scoped<ProtectionRecord>("protections"),
      stars: scoped<StarRecord>("stars"),
      watches: scoped<WatchRecord>("watches"),
      releases: scoped<ReleaseRecord>("releases"),
      webhooks: scoped<WebhookRecord>("webhooks"),
      webhookDeliveries: scoped<WebhookDeliveryRecord>("webhookDeliveries"),
      mergeQueue: scoped<MergeQueueRecord>("mergeQueue"),
      checkRuns: scoped<CheckRunRecord>("checkRuns"),
      statuses: scoped<StatusRecord>("statuses"),
      runs: scoped<RunRecord>("runs"),
      jobs: scoped<JobRecord>("jobs"),
      artifacts: scoped<ArtifactRecord>("artifacts"),
      counters,

      async allocate(kind) {
        // One statement, so two replicas cannot be handed the same number. `pull` uses
        // the issue sequence on purpose: a number addresses both views of one object.
        const name = kind === "pull" ? "issue" : kind;
        // `executeRows`, not `query`: rqlite's query endpoint serves only reads, and this
        // statement is a write even though it ends in RETURNING.
        const rows = await driver.executeRows<{ value: number }>(
          `INSERT INTO counters (kind, scope, name, value) VALUES (?, ?, ?, 1)
         ON CONFLICT(kind, scope, name) DO UPDATE SET value = counters.value + 1
         RETURNING value`,
          [COUNTER_KIND, key, name],
        );
        const value = Number(rows[0]?.value);
        if (!Number.isFinite(value)) {
          throw new Error(`counter ${name} in ${key} returned no value`);
        }
        return value;
      },

      async closingLinks(number) {
        const rows = await driver.query<{ target_number: number }>(
          `SELECT DISTINCT target_number FROM issue_links
          WHERE scope = ? AND subject_number = ? AND via_kind = 'pulls'
            AND target_scope = ? AND closes = 1
          ORDER BY target_number
          LIMIT 50`,
          [key, number, key],
          "weak",
        );
        return rows.map((row) => Number(row.target_number));
      },

      resolveLinks,

      async links(number) {
        const rows = await driver.query<{ target_scope: string; target_number: number }>(
          `SELECT target_scope, target_number FROM issue_links
          WHERE scope = ? AND subject_number = ?
          ORDER BY target_scope ASC, target_number ASC
          LIMIT 50`,
          [key, number],
          "weak",
        );
        const local = rows.filter((row) => row.target_scope === key);
        const resolved = await resolveLinks(local.map((row) => Number(row.target_number)));

        const out: IssueLink[] = [];
        for (const row of local) {
          const hit = resolved.get(Number(row.target_number));
          if (!hit) continue;
          out.push({ scope: key, number: Number(row.target_number), ...hit });
        }
        for (const row of rows) {
          if (row.target_scope === key) continue;
          out.push({ scope: row.target_scope, number: Number(row.target_number) });
        }
        return out;
      },

      async commentCounts(type, numbers) {
        const wanted = [...new Set(numbers)];
        const counts = new Map<number, number>();
        // Same 500-row chunking as `listByIds`: the store's variable limit is a runtime
        // surprise, and `json_each` keeps this one statement per chunk.
        for (let index = 0; index < wanted.length; index += 500) {
          const chunk = wanted.slice(index, index + 500);
          const rows = await driver.query<{ subject: number; count: number }>(
            `SELECT json_extract(doc, '$.subjectNumber') AS subject, COUNT(*) AS count
             FROM records
            WHERE kind = 'comments' AND scope = ?
              AND json_extract(doc, '$.subjectType') = ?
              AND json_extract(doc, '$.subjectNumber') IN (SELECT value FROM json_each(?))
            GROUP BY subject`,
            [key, type, JSON.stringify(chunk)],
            "weak",
          );
          for (const row of rows) counts.set(Number(row.subject), Number(row.count));
        }
        return counts;
      },

      runDir(runId) {
        const path = join(dir, "runs", runId);
        mkdirSync(path, { recursive: true });
        return path;
      },

      assetsDir(releaseId) {
        const path = join(dir, "assets", releaseId);
        mkdirSync(path, { recursive: true });
        return path;
      },

      async flush() {},

      corruption() {
        return undefined;
      },
    };

    repos.set(key, state);
    return state;
  };
}
