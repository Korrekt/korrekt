import type { Hono } from "hono";

import { notify } from "../../policy/notifications";
import { commentPayload, issuePayload } from "../../webhooks/payloads";
import { ConflictError } from "../../store/jsonl";
import { filterInSql } from "../../store/sql-collection";
import {
  EMPTY_REACTIONS,
  reactionGroupKey,
  reactionsFor,
  reactionSummaries,
  summariseReactions,
  type ReactionSummary,
} from "../../store/reactions";
import type {
  Actor,
  CommentRecord,
  IssueRecord,
  LabelRecord,
  MilestoneRecord,
  PullRecord,
  RecordFilter,
  RecordOrder,
  RepoStore,
} from "../../store/types";
import {
  auditRequest,
  actorFromClaims,
  apiUrl,
  canWrite,
  htmlUrl,
  iso,
  labelLookup,
  loadRepo,
  newJsonCache,
  nodeId,
  numericId,
  paginate,
  pagination,
  sendJson,
  setLink,
  unprocessable,
  userJson,
  type ApiDeps,
  type ApiEnv,
  type ApiContext,
  type JsonCache,
} from "./helpers";

async function readJson(c: ApiContext): Promise<Record<string, unknown> | undefined> {
  try {
    const value = (await c.req.json()) as unknown;
    return typeof value === "object" && value !== null
      ? (value as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

function numberParam(c: ApiContext, name = "number"): number | undefined {
  const value = Number(c.req.param(name));
  return Number.isInteger(value) && value > 0 ? value : undefined;
}

/** Exported for the importer (0068), which must normalise a source's colour the same way. */
export function labelColour(value: unknown): string {
  const raw = typeof value === "string" ? value.replace(/^#/, "") : "";
  return /^[0-9a-fA-F]{6}$/.test(raw) ? raw.toLowerCase() : "ededed";
}

export function labelJson(deps: ApiDeps, key: string, label: LabelRecord): Record<string, unknown> {
  return {
    id: numericId(`label:${key}:${label.name}`),
    node_id: nodeId("Label", `${key}#${label.name}`),
    url: apiUrl(deps, `/repos/${key}/labels/${encodeURIComponent(label.name)}`),
    name: label.name,
    color: label.color,
    default: false,
    description: label.description || null,
  };
}

/**
 * Open and closed issues for one milestone. A count in the store, not a read of the whole
 * issue collection: a page of a hundred rows must not cost a hundred scans (performance.md).
 */
interface MilestoneCounts {
  open: number;
  closed: number;
}

async function milestoneCounts(
  deps: ApiDeps,
  key: string,
  number: number,
  cache?: IssueListCache,
): Promise<MilestoneCounts> {
  const issues = deps.store.repo(key).issues;
  const count = issues.count?.bind(issues);
  const read = async (): Promise<MilestoneCounts> => {
    if (!count) {
      const assigned = (await issues.list()).filter((issue) => issue.milestone === number);
      return {
        open: assigned.filter((issue) => issue.state === "open").length,
        closed: assigned.filter((issue) => issue.state === "closed").length,
      };
    }
    const [open, closed] = await Promise.all([
      count({ milestone: number, state: "open" }),
      count({ milestone: number, state: "closed" }),
    ]);
    return { open, closed };
  };

  if (!cache) return read();
  // One read per milestone on the page: the same milestone repeats across rows.
  cache.milestoneCounts ??= new Map();
  let pending = cache.milestoneCounts.get(number);
  if (!pending) {
    pending = read();
    cache.milestoneCounts.set(number, pending);
  }
  return pending;
}

async function milestoneJson(
  deps: ApiDeps,
  key: string,
  milestone: MilestoneRecord,
  cache?: IssueListCache,
): Promise<Record<string, unknown>> {
  const counts = await milestoneCounts(deps, key, milestone.number, cache);

  return {
    url: apiUrl(deps, `/repos/${key}/milestones/${milestone.number}`),
    html_url: htmlUrl(deps, `/${key}/milestone/${milestone.number}`),
    labels_url: apiUrl(deps, `/repos/${key}/milestones/${milestone.number}/labels`),
    id: numericId(`milestone:${key}:${milestone.number}`),
    node_id: nodeId("Milestone", `${key}#${milestone.number}`),
    number: milestone.number,
    title: milestone.title,
    description: milestone.description || null,
    creator: milestone.creator ? await userJson(deps, milestone.creator.login) : null,
    open_issues: counts.open,
    closed_issues: counts.closed,
    state: milestone.state,
    created_at: iso(milestone.createdAt),
    updated_at: iso(milestone.updatedAt),
    due_on: milestone.dueOn ? iso(milestone.dueOn) : null,
    closed_at: milestone.state === "closed" ? iso(milestone.updatedAt) : null,
  };
}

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
  createdAt: number;
  updatedAt: number;
  closedAt?: number;
}

/** What a page of issues learns once: labels, milestones and comment counts. */
interface IssueListCache extends JsonCache {
  comments?: Promise<Map<string, number>>;
  /** Every subject's reaction summary, one pass for a list of rows (0081). */
  reactions?: Promise<Map<string, ReactionSummary>>;
  milestones?: Promise<Map<number, MilestoneRecord>>;
  milestoneCounts?: Map<number, Promise<MilestoneCounts>>;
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
  };
}

async function issueJson(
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
async function pullIssueJson(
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

async function commentJson(
  deps: ApiDeps,
  key: string,
  comment: CommentRecord,
  repo: RepoStore,
): Promise<Record<string, unknown>> {
  const url = apiUrl(deps, `/repos/${key}/issues/comments/${numericId(comment.id)}`);

  return {
    url,
    html_url: htmlUrl(
      deps,
      `/${key}/issues/${comment.subjectNumber}#issuecomment-${numericId(comment.id)}`,
    ),
    issue_url: apiUrl(deps, `/repos/${key}/issues/${comment.subjectNumber}`),
    id: numericId(comment.id),
    node_id: nodeId("IssueComment", comment.id),
    user: await userJson(deps, comment.author.login),
    created_at: iso(comment.createdAt),
    updated_at: iso(comment.updatedAt),
    author_association: "MEMBER",
    body: comment.body,
    reactions: summariseReactions(
      await reactionsFor(repo, "comment", comment.subjectNumber, comment.id),
    ),
    performed_via_github_app: null,
  };
}

async function findComment(repo: RepoStore, id: number): Promise<CommentRecord | undefined> {
  return (await repo.comments.list()).find(
    (comment) => comment.subjectType === "issue" && numericId(comment.id) === id,
  );
}

async function findIssueByKey(repo: RepoStore, key: string): Promise<IssueRecord | undefined> {
  return await repo.issues.get(key);
}

async function mutateIssue(
  repo: RepoStore,
  number: number,
  change: (issue: IssueRecord) => IssueRecord | Promise<IssueRecord>,
): Promise<IssueRecord | undefined> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const current = await repo.issues.get(String(number));
    if (!current) return undefined;

    const next = { ...(await change(current)), version: current.version + 1 };
    try {
      // Awaited inside the try: a version conflict arrives as a rejection, and this is
      // the catch that drives the retry.
      return await repo.issues.put(next, current.version);
    } catch (error) {
      if (error instanceof ConflictError) continue;
      throw error;
    }
  }

  throw new ConflictError(`issue ${number} kept changing`);
}

async function findPullByNumber(repo: RepoStore, number: number): Promise<PullRecord | undefined> {
  return (await repo.pulls.list()).find((pull) => pull.number === number);
}

/**
 * `mutateIssue` for the pull bucket, with the same compare-and-set guard (D7). The loop is
 * repeated rather than imported from `pulls.ts` because that module imports the label
 * helpers below; importing back would make the pair cyclic.
 */
async function mutatePull(
  repo: RepoStore,
  number: number,
  change: (pull: PullRecord) => PullRecord,
): Promise<PullRecord | undefined> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const current = await findPullByNumber(repo, number);
    if (!current) return undefined;

    const next = { ...change(current), version: current.version + 1 };
    try {
      // Await inside the try: a conflict is a rejection, and the retry depends on it.
      return await repo.pulls.put(next, current.version);
    } catch (error) {
      if (error instanceof ConflictError) continue;
      throw error;
    }
  }

  throw new ConflictError(`pull ${number} kept changing`);
}

/** Whichever bucket holds a number, tagged so the caller can pick the shape to answer in. */
type IssueOrPull = { kind: "issue"; issue: IssueRecord } | { kind: "pull"; pull: PullRecord };

/**
 * Applies `change` to the issue holding the number, or to the pull when no issue does.
 * GitHub numbers issues and pull requests in one sequence and documents the label and
 * assignee routes under `/issues` as the ones a pull request uses too, so a 404 here
 * would break `gh pr edit --add-label` and `gh pr edit --add-assignee`.
 */
async function onIssueOrPull(
  repo: RepoStore,
  number: number,
  change: {
    issue: (issue: IssueRecord) => IssueRecord;
    pull: (pull: PullRecord) => PullRecord;
  },
): Promise<IssueOrPull | undefined> {
  const issue = await mutateIssue(repo, number, change.issue);
  if (issue) return { kind: "issue", issue };

  const pull = await mutatePull(repo, number, change.pull);
  if (pull) return { kind: "pull", pull };
  return undefined;
}

function labelsOf(record: IssueOrPull): string[] {
  return record.kind === "issue" ? record.issue.labels : (record.pull.labels ?? []);
}

function issueOrPullJson(
  deps: ApiDeps,
  key: string,
  record: IssueOrPull,
  repo: RepoStore,
): Promise<Record<string, unknown>> {
  return record.kind === "issue"
    ? issueJson(deps, key, record.issue, repo)
    : pullIssueJson(deps, key, record.pull, repo);
}

export function stringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => {
      if (typeof item === "string") return item;
      if (typeof item === "object" && item !== null && "name" in item) {
        const name = (item as { name?: unknown }).name;
        return typeof name === "string" ? name : "";
      }
      return "";
    })
    .map((item) => item.trim())
    .filter(Boolean);
}

export async function normaliseLabels(
  deps: ApiDeps,
  repo: RepoStore,
  key: string,
  names: string[],
): Promise<string[]> {
  const result: string[] = [];

  for (const requested of names) {
    const existing = (await repo.labels.list()).find(
      (label) => label.name.toLowerCase() === requested.toLowerCase(),
    );

    if (existing) {
      result.push(existing.name);
      continue;
    }

    // GitHub refuses an unknown label. Creating one with a neutral colour is
    // friendlier for a single-operator forge and keeps `gh issue create
    // --label` working without a separate setup step.
    const label: LabelRecord = {
      id: requested,
      name: requested,
      color: "ededed",
      description: "",
      version: 1,
    };
    await repo.labels.put(label, 0);
    result.push(label.name);
  }

  return [...new Set(result)];
}

/** Everything the issue list narrows and orders by, parsed once. */
export interface IssueListQuery {
  filter: RecordFilter;
  order: RecordOrder;
  /**
   * False when SQL cannot answer this query exactly — an unknown parameter, a milestone
   * that is not a number. The scan below ignores what it cannot parse, exactly as before.
   */
  expressible: boolean;
}

const ISSUE_LIST_PARAMS = new Set([
  "state",
  "labels",
  "creator",
  "assignee",
  "milestone",
  "sort",
  "direction",
  "page",
  "per_page",
]);

/**
 * Reads the query string into the filter both paths evaluate.
 *
 * The parameters and values are the ones this route has always honoured; a parameter it
 * does not know keeps the question open, so the answer comes from the scan rather than
 * from a filter that quietly dropped it.
 */
export function issueListQuery(query: Record<string, string>): IssueListQuery {
  const state = query.state ?? "open";
  const labels = (query.labels ?? "")
    .split(",")
    .map((label) => label.trim())
    .filter(Boolean);

  const filter: RecordFilter = {
    ...(state === "all" ? {} : { state }),
    ...(labels.length > 0 ? { labels } : {}),
    ...(query.creator ? { author: query.creator } : {}),
    ...(query.assignee ? { assignee: query.assignee } : {}),
  };

  let expressible = Object.keys(query).every((name) => ISSUE_LIST_PARAMS.has(name));

  const milestone = query.milestone;
  if (milestone) {
    if (milestone === "none") filter.milestone = "none";
    else if (/^-?\d+$/.test(milestone)) filter.milestone = Number(milestone);
    // The scan compares against `NaN` and keeps nothing; only the scan can say that.
    else expressible = false;
  }

  const sort = query.sort ?? "created";
  const order: RecordOrder = {
    field: sort === "updated" ? "updatedAt" : sort === "comments" ? "commentCount" : "createdAt",
    direction: query.direction === "asc" ? "asc" : "desc",
  };

  return { filter, order, expressible };
}

/**
 * The list the route answered before the store could narrow: filter in memory, then sort.
 *
 * It is both the fallback for a query SQL cannot express and the reference the paged path
 * must equal, so it keeps the original comparators — including that sorting is stable, so
 * two records with the same key stay in `list()`'s order.
 */
export function selectIssues(items: readonly IssueRecord[], query: IssueListQuery): IssueRecord[] {
  const { filter } = query;
  const selected = items.filter((issue) => {
    if (filter.state !== undefined && issue.state !== filter.state) return false;
    if (filter.stateNot !== undefined && issue.state === filter.stateNot) return false;
    if (filter.labels) {
      for (const label of filter.labels) {
        const wanted = label.toLowerCase();
        if (!issue.labels.some((name) => name.toLowerCase() === wanted)) return false;
      }
    }
    if (filter.author !== undefined && issue.author.login !== filter.author) return false;
    if (filter.assignee === "none") {
      if (issue.assignees.length !== 0) return false;
    } else if (filter.assignee !== undefined && !issue.assignees.includes(filter.assignee)) {
      return false;
    }
    if (filter.milestone === "none") {
      if (issue.milestone !== undefined) return false;
    } else if (filter.milestone !== undefined && issue.milestone !== filter.milestone) {
      return false;
    }
    return true;
  });

  const direction = query.order.direction === "asc" ? 1 : -1;
  const key = query.order.field;
  // `filter` already returned a fresh array, so sorting it in place mutates nothing of the
  // caller's.
  return selected.sort((left, right) =>
    left[key] < right[key] ? -direction : left[key] > right[key] ? direction : 0,
  );
}

export function registerIssueRoutes(api: Hono<ApiEnv>, deps: ApiDeps): void {
  api.get("/repos/:owner/:repo/issues", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;

    const repo = deps.store.repo(loaded.key);
    const issues = repo.issues;
    const query = issueListQuery(c.req.query());
    const page = pagination(c);

    const render = async (items: IssueRecord[]) => {
      // One cache for the whole page: a hundred rows must not cost a hundred reads of the
      // same labels, milestones and comment list (see JsonCache).
      const cache = newJsonCache() as IssueListCache;
      // Counted, not listed: reading every comment to count a page's discussion was most
      // of this route's cost at an imported volume (performance.md).
      if (repo.commentCounts) {
        cache.comments = repo
          .commentCounts(
            "issue",
            items.map((issue) => issue.number),
          )
          .then((counts) => {
            const keyed = new Map<string, number>();
            for (const [number, count] of counts) keyed.set(`issue:${number}`, count);
            return keyed;
          });
      }
      return sendJson(
        c,
        await Promise.all(items.map((issue) => issueJson(deps, loaded.key, issue, repo, cache))),
      );
    };

    // The page and its total are asked of the store only when SQL means exactly what the
    // scan below means. Anything else — an unknown parameter, a label `NOCASE` cannot fold
    // — takes the scan, which is still the answer the route always gave.
    if (query.expressible && filterInSql(query.filter) && issues.listPage && issues.count) {
      const [items, total] = await Promise.all([
        issues.listPage({
          limit: page.perPage,
          offset: (page.page - 1) * page.perPage,
          filter: query.filter,
          order: query.order,
        }),
        issues.count(query.filter),
      ]);
      setLink(c, total, page);
      return render(items);
    }

    const items = selectIssues(await issues.list(), query);
    setLink(c, items.length, page);
    return render(paginate(items, page));
  });

  api.post("/repos/:owner/:repo/issues", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;

    const body = await readJson(c);
    if (!body) return unprocessable(c, "A JSON body is required.");
    const title = typeof body.title === "string" ? body.title.trim() : "";
    if (!title) return unprocessable(c, "title is required.");

    const repo = deps.store.repo(loaded.key);
    const number = await repo.allocate("issue");
    const labels = await normaliseLabels(deps, repo, loaded.key, stringList(body.labels));
    const assignees = stringList(body.assignees);
    const milestone = typeof body.milestone === "number" ? body.milestone : undefined;
    const now = deps.now();
    const actor = actorFromClaims(loaded.claims, deps.publicUrl);

    const issue: IssueRecord = {
      id: String(number),
      version: 1,
      number,
      title,
      body: typeof body.body === "string" ? body.body : "",
      state: "open",
      locked: false,
      author: actor,
      assignees,
      labels,
      ...(milestone !== undefined ? { milestone } : {}),
      commentCount: 0,
      createdAt: now,
      updatedAt: now,
    };

    await repo.issues.put(issue, 0);
    deps.webhooks?.emit({
      repo: loaded.key,
      event: "issues",
      action: "opened",
      actor,
      data: { issue: issuePayload(issue) },
    });
    await notify(deps, {
      logins: assignees,
      actor: actor.login,
      repo: loaded.key,
      subjectType: "issue",
      subjectNumber: number,
      reason: "assign",
      title,
      url: htmlUrl(deps, `/${loaded.key}/issues/${number}`),
    });

    return sendJson(c, await issueJson(deps, loaded.key, issue, repo), 201);
  });

  api.get("/repos/:owner/:repo/issues/:number", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;

    const number = numberParam(c);
    if (!number) return c.json({ message: "Not Found" }, 404);
    const repo = deps.store.repo(loaded.key);
    const issue = await findIssueByKey(repo, String(number));
    if (issue) return sendJson(c, await issueJson(deps, loaded.key, issue, repo));

    // A pull request answered from the issue path, as GitHub does it: the two share one
    // number sequence as far as a client is concerned, and the issue view is the shape
    // `gh` and the web UI already know how to read.
    const pull = await findPullByNumber(repo, number);
    if (!pull) return c.json({ message: "Not Found" }, 404);
    return sendJson(c, await pullIssueJson(deps, loaded.key, pull, repo));
  });

  /**
   * The references recorded on a record's text (0071).
   *
   * Not a GitHub endpoint: GitHub derives links from its timeline service and exposes no
   * read for them. Korrekt records the references when the body or comment is written, so
   * this answers from one indexed read and never scans. A cross-repository reference keeps
   * its number and `null` metadata — this repository never read the other record.
   */
  api.get("/repos/:owner/:repo/issues/:number/links", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;

    const number = numberParam(c);
    if (!number) return c.json({ message: "Not Found" }, 404);
    const repo = deps.store.repo(loaded.key);
    // Numbers are shared by issues and pulls, so the subject is whichever holds this one.
    const record =
      (await findIssueByKey(repo, String(number))) ?? (await findPullByNumber(repo, number));
    if (!record) return c.json({ message: "Not Found" }, 404);

    const links = (await repo.links?.(number)) ?? [];
    return sendJson(
      c,
      links.map((link) => ({
        repository: link.scope,
        number: link.number,
        kind: link.kind ?? null,
        title: link.title ?? null,
        state: link.state ?? null,
      })),
    );
  });

  api.patch("/repos/:owner/:repo/issues/:number", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;

    const number = numberParam(c);
    if (!number) return c.json({ message: "Not Found" }, 404);
    const body = await readJson(c);
    if (!body) return unprocessable(c, "A JSON body is required.");

    const repo = deps.store.repo(loaded.key);
    const previous = await findIssueByKey(repo, String(number));
    const actor = actorFromClaims(loaded.claims, deps.publicUrl);
    const now = deps.now();
    let assignedNow: string[] = [];
    let closedNow = false;

    const updated = await mutateIssue(repo, number, async (issue) => {
      const next = { ...issue };

      if (typeof body.title === "string") next.title = body.title;
      if (typeof body.body === "string") next.body = body.body;
      if (body.state === "open" || body.state === "closed") {
        next.state = body.state;
        if (body.state === "closed" && issue.state !== "closed") {
          next.closedAt = now;
          closedNow = true;
        }
        if (body.state === "open") delete next.closedAt;
      }
      if (body.labels !== undefined) {
        next.labels = await normaliseLabels(deps, repo, loaded.key, stringList(body.labels));
      }
      if (body.assignees !== undefined) {
        const assignees = stringList(body.assignees);
        assignedNow = assignees.filter((login) => !issue.assignees.includes(login));
        next.assignees = assignees;
      }
      if (typeof body.milestone === "number" || body.milestone === null) {
        if (body.milestone === null) delete next.milestone;
        else next.milestone = body.milestone;
      }

      next.updatedAt = now;
      return next;
    });

    if (!updated) return c.json({ message: "Not Found" }, 404);

    deps.webhooks?.emit({
      repo: loaded.key,
      event: "issues",
      action:
        body.state === "closed" && closedNow
          ? "closed"
          : body.state === "open" && previous?.state === "closed"
            ? "reopened"
            : "edited",
      actor,
      data: { issue: issuePayload(updated) },
    });

    await notify(deps, {
      logins: assignedNow,
      actor: actor.login,
      repo: loaded.key,
      subjectType: "issue",
      subjectNumber: number,
      reason: "assign",
      title: updated.title,
      url: htmlUrl(deps, `/${loaded.key}/issues/${number}`),
    });
    if (closedNow) {
      await notify(deps, {
        logins: [updated.author.login],
        actor: actor.login,
        repo: loaded.key,
        subjectType: "issue",
        subjectNumber: number,
        reason: "state_change",
        title: updated.title,
        url: htmlUrl(deps, `/${loaded.key}/issues/${number}`),
      });
    }

    return sendJson(c, await issueJson(deps, loaded.key, updated, repo));
  });

  // Comments are registered before `/:number` so the comments path wins.
  /**
   * `gh issue delete` — and, because a pull request shares the number space, the same
   * route `gh pr lock` uses. A number that is a pull request is answered as one, so a
   * caller does not have to know which half of the API it is talking to.
   */
  api.delete("/repos/:owner/:repo/issues/:number", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;

    const number = numberParam(c);
    if (!number) return c.json({ message: "Not Found" }, 404);
    const repo = deps.store.repo(loaded.key);
    const issue = await findIssueByKey(repo, String(number));
    if (!issue) return c.json({ message: "Not Found" }, 404);

    await repo.issues.delete(issue.id, issue.version);
    // Comments belong to the issue; leaving them behind would make the projection grow
    // without anything able to read them.
    for (const comment of (await repo.comments.list()).filter(
      (entry) => entry.subjectType === "issue" && entry.subjectNumber === number,
    )) {
      await repo.comments.delete(comment.id, comment.version);
    }

    await auditRequest(c, deps, {
      action: "issue.delete",
      claims: loaded.claims,
      scope: loaded.key,
      target: `${loaded.key}#${number}`,
      detail: { title: issue.title.slice(0, 80) },
    });
    return c.body(null, 204);
  });

  const lock = (locked: boolean) => async (c: ApiContext) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;

    const number = numberParam(c);
    if (!number) return c.json({ message: "Not Found" }, 404);
    const repo = deps.store.repo(loaded.key);

    const issue = await findIssueByKey(repo, String(number));
    if (issue) {
      await repo.issues.put(
        { ...issue, locked, version: issue.version + 1, updatedAt: deps.now() },
        issue.version,
      );
    } else {
      // A pull request locked through the issue route, exactly as GitHub does it.
      const pull = (await repo.pulls.list()).find((entry) => entry.number === number);
      if (!pull) return c.json({ message: "Not Found" }, 404);
      await repo.pulls.put(
        { ...pull, locked, version: pull.version + 1, updatedAt: deps.now() },
        pull.version,
      );
    }

    await auditRequest(c, deps, {
      action: "issue.lock",
      claims: loaded.claims,
      scope: loaded.key,
      target: `${loaded.key}#${number}`,
      detail: { locked },
    });
    return c.body(null, 204);
  };

  api.put("/repos/:owner/:repo/issues/:number/lock", lock(true));
  api.delete("/repos/:owner/:repo/issues/:number/lock", lock(false));

  api.get("/repos/:owner/:repo/issues/comments/:comment", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;
    const id = Number(c.req.param("comment"));
    if (!Number.isInteger(id)) return c.json({ message: "Not Found" }, 404);
    const repo = deps.store.repo(loaded.key);
    const comment = await findComment(repo, id);
    if (!comment) return c.json({ message: "Not Found" }, 404);
    return sendJson(c, await commentJson(deps, loaded.key, comment, repo));
  });

  api.patch("/repos/:owner/:repo/issues/comments/:comment", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;
    const id = Number(c.req.param("comment"));
    const body = await readJson(c);
    if (!Number.isInteger(id) || !body || typeof body.body !== "string") {
      return unprocessable(c, "body is required.");
    }

    const repo = deps.store.repo(loaded.key);
    const comment = await findComment(repo, id);
    if (!comment) return c.json({ message: "Not Found" }, 404);

    const updated: CommentRecord = {
      ...comment,
      body: body.body,
      updatedAt: deps.now(),
      version: comment.version + 1,
    };
    await repo.comments.put(updated, comment.version);
    return sendJson(c, await commentJson(deps, loaded.key, updated, repo));
  });

  api.delete("/repos/:owner/:repo/issues/comments/:comment", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;
    const id = Number(c.req.param("comment"));
    const repo = deps.store.repo(loaded.key);
    const comment = await findComment(repo, id);
    if (!comment) return c.json({ message: "Not Found" }, 404);
    await repo.comments.delete(comment.id, comment.version);
    return c.body(null, 204);
  });

  api.get("/repos/:owner/:repo/issues/:number/comments", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;
    const number = numberParam(c);
    if (!number) return c.json({ message: "Not Found" }, 404);

    const repo = deps.store.repo(loaded.key);
    const items = (await repo.comments.list())
      .filter((comment) => comment.subjectType === "issue" && comment.subjectNumber === number)
      .sort((left, right) => left.createdAt - right.createdAt);

    const page = pagination(c);
    setLink(c, items.length, page);
    return sendJson(
      c,
      await Promise.all(
        paginate(items, page).map((comment) => commentJson(deps, loaded.key, comment, repo)),
      ),
    );
  });

  api.post("/repos/:owner/:repo/issues/:number/comments", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;
    const number = numberParam(c);
    if (!number) return c.json({ message: "Not Found" }, 404);

    const body = await readJson(c);
    if (!body || typeof body.body !== "string" || body.body.trim() === "") {
      return unprocessable(c, "body is required.");
    }

    const repo = deps.store.repo(loaded.key);
    const issue = await repo.issues.get(String(number));
    if (!issue) return c.json({ message: "Not Found" }, 404);

    const actor = actorFromClaims(loaded.claims, deps.publicUrl);
    const now = deps.now();
    const comment: CommentRecord = {
      id: crypto.randomUUID(),
      version: 1,
      subjectType: "issue",
      subjectNumber: number,
      author: actor,
      body: body.body,
      createdAt: now,
      updatedAt: now,
    };
    await repo.comments.put(comment, 0);
    deps.webhooks?.emit({
      repo: loaded.key,
      event: "issue_comment",
      action: "created",
      actor,
      data: { issue: issuePayload(issue), comment: commentPayload(comment) },
    });

    await notify(deps, {
      logins: [issue.author.login, ...issue.assignees],
      actor: actor.login,
      repo: loaded.key,
      subjectType: "issue",
      subjectNumber: number,
      reason: "comment",
      title: issue.title,
      url: htmlUrl(deps, `/${loaded.key}/issues/${number}`),
    });

    return sendJson(c, await commentJson(deps, loaded.key, comment, repo), 201);
  });

  // ── labels ──────────────────────────────────────────────────────────────
  api.get("/repos/:owner/:repo/labels", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;
    const labels = await deps.store.repo(loaded.key).labels.list();
    const page = pagination(c);
    setLink(c, labels.length, page);
    return sendJson(
      c,
      paginate(labels, page).map((label) => labelJson(deps, loaded.key, label)),
    );
  });

  api.post("/repos/:owner/:repo/labels", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;
    const body = await readJson(c);
    const name = typeof body?.name === "string" ? body.name.trim() : "";
    if (!body || !name) return unprocessable(c, "name is required.");

    const repo = deps.store.repo(loaded.key);
    if (
      (await repo.labels.list()).some((label) => label.name.toLowerCase() === name.toLowerCase())
    ) {
      return unprocessable(c, "That label already exists.");
    }

    const label: LabelRecord = {
      id: name,
      version: 1,
      name,
      color: labelColour(body.color),
      description: typeof body.description === "string" ? body.description : "",
    };
    await repo.labels.put(label, 0);
    return sendJson(c, labelJson(deps, loaded.key, label), 201);
  });

  const labelName = (c: ApiContext): string => {
    const marker = `/repos/${c.req.param("owner")}/${c.req.param("repo")}/labels/`;
    const index = c.req.path.indexOf(marker);
    return index === -1 ? "" : decodeURIComponent(c.req.path.slice(index + marker.length));
  };

  api.get("/repos/:owner/:repo/labels/*", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;
    const name = labelName(c);
    const label = (await deps.store.repo(loaded.key).labels.list()).find(
      (candidate) => candidate.name === name,
    );
    if (!label) return c.json({ message: "Not Found" }, 404);
    return sendJson(c, labelJson(deps, loaded.key, label));
  });

  api.patch("/repos/:owner/:repo/labels/*", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;
    const name = labelName(c);
    const body = await readJson(c);
    if (!body) return unprocessable(c, "A JSON body is required.");

    const repo = deps.store.repo(loaded.key);
    const label = (await repo.labels.list()).find((candidate) => candidate.name === name);
    if (!label) return c.json({ message: "Not Found" }, 404);

    const updated: LabelRecord = {
      ...label,
      name:
        typeof body.new_name === "string" && body.new_name.trim()
          ? body.new_name.trim()
          : label.name,
      color: body.color !== undefined ? labelColour(body.color) : label.color,
      description: typeof body.description === "string" ? body.description : label.description,
      version: label.version + 1,
    };
    if (updated.id !== updated.name) {
      await repo.labels.delete(label.id, label.version);
      await repo.labels.put({ ...updated, id: updated.name }, 0);
    } else {
      await repo.labels.put(updated, label.version);
    }
    return sendJson(c, labelJson(deps, loaded.key, updated));
  });

  api.delete("/repos/:owner/:repo/labels/*", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;
    const name = labelName(c);
    const repo = deps.store.repo(loaded.key);
    const label = (await repo.labels.list()).find((candidate) => candidate.name === name);
    if (!label) return c.json({ message: "Not Found" }, 404);
    await repo.labels.delete(label.id, label.version);
    return c.body(null, 204);
  });

  const storedLabel = async (repo: RepoStore, name: string): Promise<LabelRecord> =>
    (await repo.labels.get(name)) ?? {
      id: name,
      name,
      color: "ededed",
      description: "",
      version: 1,
    };

  api.post("/repos/:owner/:repo/issues/:number/labels", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;
    const number = numberParam(c);
    if (!number) return c.json({ message: "Not Found" }, 404);
    const body = await readJson(c);
    if (!body) return unprocessable(c, "A JSON body is required.");

    const repo = deps.store.repo(loaded.key);
    const names = await normaliseLabels(deps, repo, loaded.key, stringList(body.labels));
    const updated = await onIssueOrPull(repo, number, {
      issue: (issue) => ({
        ...issue,
        labels: [...new Set([...issue.labels, ...names])],
        updatedAt: deps.now(),
      }),
      pull: (pull) => ({
        ...pull,
        labels: [...new Set([...(pull.labels ?? []), ...names])],
        updatedAt: deps.now(),
      }),
    });
    if (!updated) return c.json({ message: "Not Found" }, 404);
    return sendJson(
      c,
      await Promise.all(
        labelsOf(updated).map(async (name) =>
          labelJson(deps, loaded.key, await storedLabel(repo, name)),
        ),
      ),
    );
  });

  api.put("/repos/:owner/:repo/issues/:number/labels", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;
    const number = numberParam(c);
    if (!number) return c.json({ message: "Not Found" }, 404);
    const body = await readJson(c);
    if (!body) return unprocessable(c, "A JSON body is required.");

    const repo = deps.store.repo(loaded.key);
    const labels = await normaliseLabels(deps, repo, loaded.key, stringList(body.labels));
    const updated = await onIssueOrPull(repo, number, {
      issue: (issue) => ({ ...issue, labels, updatedAt: deps.now() }),
      pull: (pull) => ({ ...pull, labels, updatedAt: deps.now() }),
    });
    if (!updated) return c.json({ message: "Not Found" }, 404);
    return sendJson(
      c,
      await Promise.all(
        labels.map(async (name) => labelJson(deps, loaded.key, await storedLabel(repo, name))),
      ),
    );
  });

  api.delete("/repos/:owner/:repo/issues/:number/labels/*", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;
    const number = numberParam(c);
    if (!number) return c.json({ message: "Not Found" }, 404);
    const marker = `/repos/${c.req.param("owner")}/${c.req.param("repo")}/issues/${number}/labels/`;
    const index = c.req.path.indexOf(marker);
    const name = index === -1 ? "" : decodeURIComponent(c.req.path.slice(index + marker.length));

    const repo = deps.store.repo(loaded.key);
    const without = (labels: string[]) => labels.filter((label) => label !== name);
    const updated = await onIssueOrPull(repo, number, {
      issue: (issue) => ({ ...issue, labels: without(issue.labels), updatedAt: deps.now() }),
      pull: (pull) => ({ ...pull, labels: without(pull.labels ?? []), updatedAt: deps.now() }),
    });
    if (!updated) return c.json({ message: "Not Found" }, 404);
    return c.body(null, 204);
  });

  // ── assignees ───────────────────────────────────────────────────────────
  api.get("/repos/:owner/:repo/assignees", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;
    const repo = deps.store.repo(loaded.key);
    const logins = new Set<string>();
    for (const issue of await repo.issues.list()) {
      logins.add(issue.author.login);
      for (const login of issue.assignees) logins.add(login);
    }
    const page = pagination(c);
    const items = [...logins].sort();
    setLink(c, items.length, page);
    return sendJson(
      c,
      await Promise.all(paginate(items, page).map((login) => userJson(deps, login))),
    );
  });

  api.post("/repos/:owner/:repo/issues/:number/assignees", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;
    const number = numberParam(c);
    if (!number) return c.json({ message: "Not Found" }, 404);
    const body = await readJson(c);
    const assignees = body ? stringList(body.assignees) : [];
    const repo = deps.store.repo(loaded.key);
    const updated = await onIssueOrPull(repo, number, {
      issue: (issue) => ({
        ...issue,
        assignees: [...new Set([...issue.assignees, ...assignees])],
        updatedAt: deps.now(),
      }),
      pull: (pull) => ({
        ...pull,
        assignees: [...new Set([...(pull.assignees ?? []), ...assignees])],
        updatedAt: deps.now(),
      }),
    });
    if (!updated) return c.json({ message: "Not Found" }, 404);
    return sendJson(c, await issueOrPullJson(deps, loaded.key, updated, repo));
  });

  api.delete("/repos/:owner/:repo/issues/:number/assignees", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;
    const number = numberParam(c);
    if (!number) return c.json({ message: "Not Found" }, 404);
    const body = await readJson(c);
    const remove = body ? stringList(body.assignees) : [];
    const repo = deps.store.repo(loaded.key);
    const kept = (assignees: string[]) => assignees.filter((login) => !remove.includes(login));
    const updated = await onIssueOrPull(repo, number, {
      issue: (issue) => ({ ...issue, assignees: kept(issue.assignees), updatedAt: deps.now() }),
      pull: (pull) => ({ ...pull, assignees: kept(pull.assignees ?? []), updatedAt: deps.now() }),
    });
    if (!updated) return c.json({ message: "Not Found" }, 404);
    return sendJson(c, await issueOrPullJson(deps, loaded.key, updated, repo));
  });

  // ── milestones ──────────────────────────────────────────────────────────
  api.get("/repos/:owner/:repo/milestones", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;
    const state = c.req.query("state") ?? "open";
    const items = (await deps.store.repo(loaded.key).milestones.list()).filter(
      (milestone) => state === "all" || milestone.state === state,
    );
    const page = pagination(c);
    setLink(c, items.length, page);
    return sendJson(
      c,
      await Promise.all(
        paginate(items, page).map((milestone) => milestoneJson(deps, loaded.key, milestone)),
      ),
    );
  });

  api.post("/repos/:owner/:repo/milestones", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;
    const body = await readJson(c);
    const title = typeof body?.title === "string" ? body.title.trim() : "";
    if (!body || !title) return unprocessable(c, "title is required.");

    const repo = deps.store.repo(loaded.key);
    const number = await repo.allocate("milestone");
    const now = deps.now();
    const milestone: MilestoneRecord = {
      id: String(number),
      version: 1,
      number,
      title,
      description: typeof body.description === "string" ? body.description : "",
      state: "open",
      creator: actorFromClaims(loaded.claims, deps.publicUrl),
      ...(typeof body.due_on === "string" && body.due_on
        ? { dueOn: Math.floor(new Date(body.due_on).getTime() / 1000) }
        : {}),
      createdAt: now,
      updatedAt: now,
    };
    await repo.milestones.put(milestone, 0);
    return sendJson(c, await milestoneJson(deps, loaded.key, milestone), 201);
  });

  api.get("/repos/:owner/:repo/milestones/:milestone", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;
    const number = Number(c.req.param("milestone"));
    const milestone = await deps.store.repo(loaded.key).milestones.get(String(number));
    if (!milestone) return c.json({ message: "Not Found" }, 404);
    return sendJson(c, await milestoneJson(deps, loaded.key, milestone));
  });

  api.patch("/repos/:owner/:repo/milestones/:milestone", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;
    const number = Number(c.req.param("milestone"));
    const body = await readJson(c);
    const repo = deps.store.repo(loaded.key);
    const milestone = await repo.milestones.get(String(number));
    if (!milestone || !body) return c.json({ message: "Not Found" }, 404);

    const updated: MilestoneRecord = {
      ...milestone,
      title: typeof body.title === "string" ? body.title : milestone.title,
      description: typeof body.description === "string" ? body.description : milestone.description,
      state: body.state === "closed" ? "closed" : body.state === "open" ? "open" : milestone.state,
      updatedAt: deps.now(),
      version: milestone.version + 1,
    };
    await repo.milestones.put(updated, milestone.version);
    return sendJson(c, await milestoneJson(deps, loaded.key, updated));
  });

  api.delete("/repos/:owner/:repo/milestones/:milestone", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;
    const number = Number(c.req.param("milestone"));
    const repo = deps.store.repo(loaded.key);
    const milestone = await repo.milestones.get(String(number));
    if (!milestone) return c.json({ message: "Not Found" }, 404);
    await repo.milestones.delete(milestone.id, milestone.version);
    return c.body(null, 204);
  });
}
