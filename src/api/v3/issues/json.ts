import {
  EMPTY_REACTIONS,
  reactionGroupKey,
  reactionsFor,
  reactionSummaries,
  summariseReactions,
  type ReactionSummary,
} from "../../../store/reactions";
import type {
  Actor,
  IssuePriority,
  IssueRecord,
  MilestoneRecord,
  PullRecord,
  RepoStore,
} from "../../../store/types";
import { parentId } from "../../../store/types";
import {
  apiUrl,
  htmlUrl,
  iso,
  labelLookup,
  nodeId,
  numericId,
  userJson,
  type ApiDeps,
  type JsonCache,
} from "../helpers";

import { dateJson } from "./fields";
import { labelJson } from "./labels";
import { milestoneCounts, milestoneJson, type MilestoneCounts } from "./milestones";
import { type IssueOrPull } from "./shared";

/**
 * The fields an issue view needs, which an issue and a pull request both carry. GitHub
 * numbers the two in one sequence and serves a pull request from `issues/:number` as
 * well, so the two records have to produce the same document.
 */
interface IssueSubject {
  /** Which bucket the comments belong to; a pull's are filed as `pull`. */
  subjectType: "issue" | "pull";
  number: number;
  title: string;
  body: string;
  state: "open" | "closed";
  locked: boolean;
  author: Actor;
  assignees: string[];
  labels: string[];
  milestone?: number;
  /** Korrekt's own fields (0094); a pull request carries none of them. */
  priority?: IssuePriority;
  startOn?: number;
  dueOn?: number;
  createdAt: number;
  updatedAt: number;
  closedAt?: number;
}

/** What a page of issues learns once: labels, milestones and comment counts. */
export interface IssueListCache extends JsonCache {
  comments?: Promise<Map<string, number>>;
  /** Every subject's reaction summary, one pass for a list of rows (0081). */
  reactions?: Promise<Map<string, ReactionSummary>>;
  milestones?: Promise<Map<number, MilestoneRecord>>;
  milestoneCounts?: Map<number, Promise<MilestoneCounts>>;
  /** Each row's parent, from one read of the relation rows for the page (0093). */
  parents?: Promise<Map<number, number>>;
}

/**
 * The parent a row would draw. One read of the relation rows answers a whole page, because
 * a list of a hundred issues must not cost a hundred lookups (performance.md); a single
 * record asks for its own row.
 */
async function parentNumberOf(
  repo: RepoStore,
  number: number,
  cache?: IssueListCache,
): Promise<number | null> {
  if (cache) {
    cache.parents ??= repo.issueParents
      .list()
      .then((rows) => new Map(rows.map((row) => [row.childNumber, row.parentNumber])));
    return (await cache.parents).get(number) ?? null;
  }
  return (await repo.issueParents.get(parentId(number)))?.parentNumber ?? null;
}

/**
 * Comments on one subject, when there is no page cache to read the count from.
 *
 * A count when the store can answer one: one issue must not read every comment in the
 * repository to say how many its discussion holds (performance.md).
 */
async function commentTotal(
  repo: RepoStore,
  subjectType: "issue" | "pull",
  number: number,
): Promise<number> {
  if (repo.commentCounts) {
    return (await repo.commentCounts(subjectType, [number])).get(number) ?? 0;
  }
  return (await repo.comments.list()).filter(
    (comment) => comment.subjectType === subjectType && comment.subjectNumber === number,
  ).length;
}

async function issueSubjectJson(
  deps: ApiDeps,
  key: string,
  issue: IssueSubject,
  repo: RepoStore,
  cache?: IssueListCache,
): Promise<Record<string, unknown>> {
  const labelSet = await labelLookup(repo, cache);
  const labels = await Promise.all(
    issue.labels.map(async (name) => {
      const stored = labelSet ? labelSet.get(name) : await repo.labels.get(name);
      return stored
        ? labelJson(deps, key, stored)
        : labelJson(deps, key, {
            id: name,
            name,
            color: "ededed",
            description: "",
            version: 1,
          });
    }),
  );

  const milestoneSet = await (cache
    ? (cache.milestones ??= repo.milestones
        .list()
        .then((rows) => new Map(rows.map((row) => [row.number, row]))))
    : undefined);
  const milestone = issue.milestone
    ? await (milestoneSet
        ? milestoneSet.get(issue.milestone)
        : repo.milestones.get(String(issue.milestone)))
    : undefined;

  // Scoped by subject kind: the two counters are separate in the store, so an issue and a
  // pull can hold the same number and their comments must not be added together.
  const commentCounts = await (cache
    ? (cache.comments ??= repo.comments.list().then((rows) => {
        const counts = new Map<string, number>();
        for (const row of rows) {
          const id = `${row.subjectType}:${row.subjectNumber}`;
          counts.set(id, (counts.get(id) ?? 0) + 1);
        }
        return counts;
      }))
    : undefined);
  const comments = commentCounts
    ? (commentCounts.get(`${issue.subjectType}:${issue.number}`) ?? 0)
    : await commentTotal(repo, issue.subjectType, issue.number);

  const reactionMap = await (cache ? (cache.reactions ??= reactionSummaries(repo)) : undefined);
  const reactions = reactionMap
    ? (reactionMap.get(reactionGroupKey("issue", issue.number)) ?? EMPTY_REACTIONS)
    : summariseReactions(await reactionsFor(repo, "issue", issue.number));

  const url = apiUrl(deps, `/repos/${key}/issues/${issue.number}`);
  // A pull request has no parent: the relation names issues only (0093).
  const parent =
    issue.subjectType === "issue" ? await parentNumberOf(repo, issue.number, cache) : null;

  return {
    url,
    repository_url: apiUrl(deps, `/repos/${key}`),
    labels_url: `${url}/labels{/name}`,
    comments_url: `${url}/comments`,
    events_url: `${url}/events`,
    html_url: htmlUrl(deps, `/${key}/issues/${issue.number}`),
    id: numericId(`issue:${key}:${issue.number}`),
    node_id: nodeId("Issue", `${key}#${issue.number}`),
    number: issue.number,
    title: issue.title,
    user: await userJson(deps, issue.author.login, {
      sub: issue.author.sub,
      login: issue.author.login,
      ...(issue.author.name ? { name: issue.author.name } : {}),
      ...(issue.author.email ? { email: issue.author.email } : {}),
      groups: [],
      exp: 0,
    }),
    labels,
    state: issue.state,
    state_reason: null,
    locked: issue.locked,
    assignee: issue.assignees[0] ? await userJson(deps, issue.assignees[0]) : null,
    assignees: await Promise.all(issue.assignees.map((login) => userJson(deps, login))),
    milestone: milestone ? await milestoneJson(deps, key, milestone, cache) : null,
    comments,
    reactions,
    created_at: iso(issue.createdAt),
    updated_at: iso(issue.updatedAt),
    closed_at: issue.closedAt ? iso(issue.closedAt) : null,
    author_association: "MEMBER",
    active_lock_reason: null,
    body: issue.body,
    performed_via_github_app: null,
    timeline_url: `${url}/timeline`,
    // Korrekt's own fields (0094). GitHub sends none of these, and a client that does not
    // know them ignores unknown keys, so the shape `gh` reads is unchanged (0009).
    priority: issue.priority ?? null,
    start_on: dateJson(issue.startOn),
    due_on: dateJson(issue.dueOn),
    parent,
  };
}

export async function issueJson(
  deps: ApiDeps,
  key: string,
  issue: IssueRecord,
  repo: RepoStore,
  cache?: IssueListCache,
): Promise<Record<string, unknown>> {
  return issueSubjectJson(deps, key, { ...issue, subjectType: "issue" }, repo, cache);
}

/**
 * The issue view of a pull request. A merged pull reads as a closed issue, and the
 * `pull_request` link is what tells a client the number is a pull rather than an issue.
 */
export async function pullIssueJson(
  deps: ApiDeps,
  key: string,
  pull: PullRecord,
  repo: RepoStore,
  cache?: IssueListCache,
): Promise<Record<string, unknown>> {
  const pullUrl = apiUrl(deps, `/repos/${key}/pulls/${pull.number}`);

  return {
    ...(await issueSubjectJson(
      deps,
      key,
      {
        subjectType: "pull",
        number: pull.number,
        title: pull.title,
        body: pull.body,
        state: pull.state === "open" ? "open" : "closed",
        locked: pull.locked ?? false,
        author: pull.author,
        assignees: pull.assignees ?? [],
        labels: pull.labels ?? [],
        createdAt: pull.createdAt,
        updatedAt: pull.updatedAt,
        ...(pull.closedAt !== undefined ? { closedAt: pull.closedAt } : {}),
      },
      repo,
      cache,
    )),
    html_url: htmlUrl(deps, `/${key}/pull/${pull.number}`),
    pull_request: {
      url: pullUrl,
      html_url: htmlUrl(deps, `/${key}/pull/${pull.number}`),
      diff_url: `${pullUrl}.diff`,
      patch_url: `${pullUrl}.patch`,
      merged_at: pull.mergedAt ? iso(pull.mergedAt) : null,
    },
  };
}

export function issueOrPullJson(
  deps: ApiDeps,
  key: string,
  record: IssueOrPull,
  repo: RepoStore,
): Promise<Record<string, unknown>> {
  return record.kind === "issue"
    ? issueJson(deps, key, record.issue, repo)
    : pullIssueJson(deps, key, record.pull, repo);
}
