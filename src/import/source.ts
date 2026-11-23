/**
 * The read side of an import (0068): a Forgejo/Gitea/GitHub repository over the
 * GitHub-compatible v1 API.
 *
 * `fetch` is injectable so the importer's tests never reach the network, and the shapes
 * below are normalised rather than mirrored from either product: Forgejo and GitHub
 * disagree about a few names (`REQUEST_CHANGES`/`CHANGES_REQUESTED`, a comment list
 * versus a count) and the importer should not have to care.
 */

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

export interface SourceRepository {
  fullName: string;
  owner: string;
  name: string;
  description: string;
  private: boolean;
  defaultBranch: string;
  createdAt?: number;
  updatedAt?: number;
}

export interface SourceLabel {
  id: string;
  name: string;
  color: string;
  description: string;
}

export interface SourceMilestone {
  id: string;
  number: number;
  title: string;
  description: string;
  state: "open" | "closed";
  dueOn?: number;
  createdAt?: number;
  updatedAt?: number;
  creator?: SourceUser;
}

export interface SourceUser {
  login: string;
}

export interface SourceIssue {
  id: string;
  number: number;
  title: string;
  body: string;
  state: "open" | "closed";
  createdAt?: number;
  updatedAt?: number;
  closedAt?: number;
  author?: SourceUser;
  labels: string[];
  /** The source milestone number, which is what an issue references. */
  milestone?: number;
  assignees: SourceUser[];
}

export interface SourceComment {
  id: string;
  body: string;
  createdAt?: number;
  updatedAt?: number;
  author?: SourceUser;
}

export interface SourcePull extends SourceIssue {
  draft: boolean;
  headRef: string;
  headSha: string;
  headRepo?: string;
  baseRef: string;
  baseSha: string;
  merged: boolean;
  mergedAt?: number;
  mergedBy?: SourceUser;
  mergeCommit?: string;
  requestedReviewers: SourceUser[];
}

export type SourceReviewState = "approved" | "changes_requested" | "commented";

export interface SourceReview {
  id: string;
  state: SourceReviewState;
  body: string;
  /** The commit the review saw. Absent means the source did not say; never guessed. */
  commitId?: string;
  submittedAt?: number;
  author?: SourceUser;
}

export interface SourceReviewComment {
  id: string;
  body: string;
  path: string;
  line?: number;
  side?: "LEFT" | "RIGHT";
  createdAt?: number;
  inReplyToId?: string;
  reviewId?: string;
  author?: SourceUser;
}

export interface SourceClient {
  readonly apiBase: string;
  repository(): Promise<SourceRepository>;
  labels(): Promise<SourceLabel[]>;
  milestones(): Promise<SourceMilestone[]>;
  issues(): Promise<SourceIssue[]>;
  pulls(): Promise<SourcePull[]>;
  comments(number: number): Promise<SourceComment[]>;
  reviews(number: number): Promise<SourceReview[]>;
  /**
   * Review comments for one pull. The `reviewIds` are the fallback path: Forgejo exposes
   * comments per review, GitHub per pull, and the client tries the pull-wide route first.
   */
  reviewComments(number: number, reviewIds: (string | number)[]): Promise<SourceReviewComment[]>;
}

/**
 * The smart-HTTP URL for the same repository. Enroute performs the fetch, so this is the
 * one URL in the importer that is not the API: it is stripped of the API suffix and given
 * the `.git` ending a Git server expects.
 */
export function gitUrlFrom(apiBase: string, fullName: string): string {
  const url = new URL(apiBase);
  url.pathname = url.pathname.replace(/\/api\/(v1|v3)$/, "");
  if (url.hostname === "api.github.com") url.hostname = "github.com";
  return `${url.toString().replace(/\/$/, "")}/${fullName}.git`;
}

/**
 * The identity the ledger keys a source object by.
 *
 * The API root is not enough: Forgejo ids are per repository, so two repositories on one
 * instance would share `(api root, issue, 42)`. The repository's own URL is the narrowest
 * base that is still legible to the operator reading the ledger.
 */
export function repositoryBaseFrom(apiBase: string, fullName: string): string {
  return gitUrlFrom(apiBase, fullName).replace(/\.git$/, "");
}

export class SourceError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = "SourceError";
  }
}

/** How many rows one page asks for. Sent as both `limit` (Forgejo) and `per_page` (GitHub). */
const PAGE_SIZE = 50;
/** A source with more pages than this is not a source this importer should hammer. */
const MAX_PAGES = 2000;
/** One page, not the whole import: a source that stops answering fails this page. */
const REQUEST_TIMEOUT_MS = 30_000;

/**
 * The API root for a repository URL.
 *
 * A Forgejo/Gitea deployment serves the API under `/api/v1` and its web URL carries no
 * hint of it. GitHub's public API is a different host, and Enterprise uses `/api/v3`.
 * Accepting all three without probing means a wrong URL fails with a legible 404 instead
 * of the client guessing which product it is talking to.
 */
export function apiBaseFrom(input: string): string {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    throw new SourceError(`--from "${input}" is not a URL`);
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new SourceError(`--from must be http or https, not ${url.protocol}`);
  }
  url.search = "";
  url.hash = "";
  const path = url.pathname.replace(/\/+$/, "");

  if (/\/api\/(v1|v3)$/.test(path)) url.pathname = path;
  else if (url.hostname === "api.github.com") url.pathname = path;
  else if (url.hostname === "github.com") {
    url.hostname = "api.github.com";
    url.pathname = "";
  } else url.pathname = `${path}/api/v1`;

  return url.toString().replace(/\/$/, "");
}

function object(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : undefined;
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function count(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value))) {
    return Number(value);
  }
  return undefined;
}

/** ISO timestamps from either product, in Unix seconds. Unparseable means unknown. */
function time(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) {
    const seconds = value > 1e12 ? Math.floor(value / 1000) : Math.floor(value);
    return seconds > 0 ? seconds : undefined;
  }
  if (typeof value !== "string" || value === "") return undefined;
  const parsed = Date.parse(value);
  // Forgejo serialises an unset Go time as 0001-01-01T00:00:00Z, which parses to a large
  // negative number. Treating that as a real close or merge time would invent history.
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed / 1000) : undefined;
}

function user(value: unknown): SourceUser | undefined {
  const raw = object(value);
  const login = raw ? text(raw.login) : "";
  return login ? { login } : undefined;
}

function users(value: unknown): SourceUser[] {
  if (!Array.isArray(value)) return [];
  return value.map(user).filter((entry): entry is SourceUser => entry !== undefined);
}

function labelNames(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.map((entry) => text(object(entry)?.name)).filter((name) => name !== "");
}

function milestoneNumber(value: unknown): number | undefined {
  const raw = object(value);
  if (!raw) return undefined;
  return count(raw.number);
}

function parseRepository(raw: Record<string, unknown>): SourceRepository {
  const owner = object(raw.owner);
  const name = text(raw.name);
  const login = text(owner?.login);
  // Some proxies omit full_name; it is derivable from the two fields, and deriving it is
  // safer than sending the fetch to "/owner/name.git" with an empty segment.
  const fullName = text(raw.full_name) || (login && name ? `${login}/${name}` : "");
  const [ownerName, pathName] = fullName.split("/");
  return {
    fullName,
    owner: login || ownerName || "",
    name: name || pathName || "",
    description: text(raw.description),
    private: raw.private === true,
    defaultBranch: text(raw.default_branch) || "main",
    ...(time(raw.created_at) !== undefined ? { createdAt: time(raw.created_at) } : {}),
    ...(time(raw.updated_at) !== undefined ? { updatedAt: time(raw.updated_at) } : {}),
  };
}

function parseLabel(raw: Record<string, unknown>): SourceLabel | undefined {
  const name = text(raw.name);
  if (!name) return undefined;
  return {
    id: count(raw.id) !== undefined ? String(raw.id) : name,
    name,
    color: text(raw.color),
    description: text(raw.description),
  };
}

function parseMilestone(raw: Record<string, unknown>): SourceMilestone | undefined {
  const number = count(raw.number);
  const title = text(raw.title);
  if (number === undefined || !title) return undefined;
  const creator = user(raw.creator) ?? user(raw.user);
  return {
    id: count(raw.id) !== undefined ? String(raw.id) : String(number),
    number,
    title,
    description: text(raw.description),
    state: raw.state === "closed" ? "closed" : "open",
    ...(time(raw.due_on) !== undefined ? { dueOn: time(raw.due_on) } : {}),
    ...(time(raw.created_at) !== undefined ? { createdAt: time(raw.created_at) } : {}),
    ...(time(raw.updated_at) !== undefined ? { updatedAt: time(raw.updated_at) } : {}),
    ...(creator ? { creator } : {}),
  };
}

function parseIssue(raw: Record<string, unknown>): SourceIssue | undefined {
  const number = count(raw.number);
  const title = text(raw.title);
  if (number === undefined || !title) return undefined;
  const author = user(raw.user);
  const assignees = users(raw.assignees);
  const milestone = milestoneNumber(raw.milestone);
  return {
    id: count(raw.id) !== undefined ? String(raw.id) : String(number),
    number,
    title,
    body: text(raw.body),
    state: raw.state === "closed" ? "closed" : "open",
    ...(time(raw.created_at) !== undefined ? { createdAt: time(raw.created_at) } : {}),
    ...(time(raw.updated_at) !== undefined ? { updatedAt: time(raw.updated_at) } : {}),
    ...(time(raw.closed_at) !== undefined ? { closedAt: time(raw.closed_at) } : {}),
    ...(author ? { author } : {}),
    labels: labelNames(raw.labels),
    ...(milestone !== undefined ? { milestone } : {}),
    // Forgejo and GitHub both have `assignees`, but older payloads carry a single
    // `assignee`; accepting either keeps a repository written years ago importable.
    assignees: assignees.length > 0 ? assignees : users([raw.assignee]),
  };
}

function parsePull(raw: Record<string, unknown>): SourcePull | undefined {
  const issue = parseIssue(raw);
  if (!issue) return undefined;
  const head = object(raw.head);
  const base = object(raw.base);
  const headRepo = object(head?.repo);
  const mergedAt = time(raw.merged_at);
  const mergedBy = user(raw.merged_by);
  const mergeCommit = text(raw.merge_commit_sha);
  return {
    ...issue,
    draft: raw.draft === true,
    headRef: text(head?.ref),
    headSha: text(head?.sha),
    ...(text(headRepo?.full_name) ? { headRepo: text(headRepo?.full_name) } : {}),
    baseRef: text(base?.ref),
    baseSha: text(base?.sha),
    merged: mergedAt !== undefined || raw.merged === true,
    ...(mergedAt !== undefined ? { mergedAt } : {}),
    ...(mergedBy ? { mergedBy } : {}),
    ...(mergeCommit ? { mergeCommit } : {}),
    requestedReviewers: users(raw.requested_reviewers),
  };
}

function parseComment(raw: Record<string, unknown>): SourceComment | undefined {
  const id = count(raw.id);
  if (id === undefined) return undefined;
  const author = user(raw.user);
  const createdAt = time(raw.created_at);
  const updatedAt = time(raw.updated_at);
  return {
    id: String(id),
    body: text(raw.body),
    ...(createdAt !== undefined ? { createdAt } : {}),
    ...(updatedAt !== undefined ? { updatedAt } : {}),
    ...(author ? { author } : {}),
  };
}

function reviewState(value: unknown): SourceReviewState | undefined {
  switch (value) {
    case "APPROVED":
      return "approved";
    case "CHANGES_REQUESTED":
    case "REQUEST_CHANGES":
      return "changes_requested";
    case "COMMENT":
    case "COMMENTED":
      return "commented";
    default:
      // PENDING has not been submitted and DISMISSED no longer stands; neither is a
      // review Korrekt could show without inventing a state for it.
      return undefined;
  }
}

function parseReview(raw: Record<string, unknown>): SourceReview | undefined {
  const id = count(raw.id);
  const state = reviewState(raw.state);
  if (id === undefined || state === undefined) return undefined;
  const author = user(raw.user);
  const commitId = text(raw.commit_id);
  const submittedAt = time(raw.submitted_at);
  return {
    id: String(id),
    state,
    body: text(raw.body),
    ...(commitId ? { commitId } : {}),
    ...(submittedAt !== undefined ? { submittedAt } : {}),
    ...(author ? { author } : {}),
  };
}

function parseReviewComment(raw: Record<string, unknown>): SourceReviewComment | undefined {
  const id = count(raw.id);
  const path = text(raw.path);
  if (id === undefined || path === "") return undefined;
  const line = count(raw.line) ?? count(raw.original_line);
  const side = raw.side === "LEFT" || raw.side === "RIGHT" ? raw.side : undefined;
  const createdAt = time(raw.created_at);
  const inReplyTo = count(raw.in_reply_to_id);
  const reviewId = count(raw.pull_request_review_id);
  const author = user(raw.user);
  return {
    id: String(id),
    body: text(raw.body),
    path,
    ...(line !== undefined ? { line } : {}),
    ...(side ? { side } : {}),
    ...(createdAt !== undefined ? { createdAt } : {}),
    ...(inReplyTo !== undefined ? { inReplyToId: String(inReplyTo) } : {}),
    ...(reviewId !== undefined ? { reviewId: String(reviewId) } : {}),
    ...(author ? { author } : {}),
  };
}

export interface SourceClientOptions {
  /** The source instance or API URL, as an administrator typed it. */
  from: string;
  token: string;
  /** `owner/name` on the source. */
  repository: string;
  fetch?: FetchLike;
}

export function createSourceClient(options: SourceClientOptions): SourceClient {
  const apiBase = apiBaseFrom(options.from);
  const parts = options.repository.trim().split("/");
  if (parts.length !== 2 || parts.some((part) => part === "")) {
    throw new SourceError(`--repository must be owner/name, not "${options.repository}"`);
  }
  const [owner, name] = parts as [string, string];
  const basePath = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`;
  const doFetch: FetchLike = options.fetch ?? (globalThis.fetch as FetchLike);

  async function request(
    path: string,
    query?: Record<string, string>,
  ): Promise<{ body: unknown; headers: Headers }> {
    const url = new URL(`${apiBase}${path}`);
    for (const [key, value] of Object.entries(query ?? {})) url.searchParams.set(key, value);
    let response: Response;
    try {
      response = await doFetch(url.toString(), {
        method: "GET",
        headers: {
          Accept: "application/json",
          Authorization: `token ${options.token}`,
          "User-Agent": "korrekt-import",
        },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (error) {
      throw new SourceError(
        `the source at ${apiBase} could not be reached: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
    if (!response.ok) {
      const detail = (await response.text().catch(() => "")).trim().slice(0, 300);
      throw new SourceError(
        `the source answered ${response.status} for ${url.pathname}${detail ? `: ${detail}` : ""}`,
        response.status,
      );
    }
    return { body: await response.json(), headers: response.headers };
  }

  async function page(path: string, query: Record<string, string> = {}): Promise<unknown[]> {
    const items: unknown[] = [];
    let complete = false;
    for (let page = 1; page <= MAX_PAGES; page += 1) {
      const answer = await request(path, {
        ...query,
        page: String(page),
        limit: String(PAGE_SIZE),
        per_page: String(PAGE_SIZE),
      });
      const rows = answer.body;
      if (!Array.isArray(rows)) {
        throw new SourceError(`the source answered a non-list for ${path}`);
      }
      items.push(...rows);
      // GitHub states whether another page exists; a server that sends no Link header
      // can only be read by the short-page rule. Either way, a cap below PAGE_SIZE must
      // not look like the end of the list.
      const link = answer.headers.get("link");
      const hasNext = link === null ? undefined : /rel="?next"?/.test(link);
      if (hasNext === false) {
        complete = true;
        break;
      }
      if (hasNext === undefined && rows.length < PAGE_SIZE) {
        complete = true;
        break;
      }
    }
    // Stopping at the cap without saying so would look like a complete import.
    if (!complete) {
      throw new SourceError(
        `the source returned more than ${MAX_PAGES * PAGE_SIZE} rows for ${path}; raise MAX_PAGES deliberately`,
      );
    }
    return items;
  }

  function rows<T>(values: unknown[], parse: (raw: Record<string, unknown>) => T | undefined) {
    const result: T[] = [];
    for (const value of values) {
      const raw = object(value);
      if (!raw) continue;
      const parsed = parse(raw);
      if (parsed !== undefined) result.push(parsed);
    }
    return result;
  }

  return {
    apiBase,
    async repository() {
      const raw = object((await request(basePath)).body);
      if (!raw) throw new SourceError("the source answered a non-object repository");
      return parseRepository(raw);
    },
    async labels() {
      return rows(await page(`${basePath}/labels`), parseLabel);
    },
    async milestones() {
      return rows(await page(`${basePath}/milestones`, { state: "all" }), parseMilestone);
    },
    async issues() {
      const values = await page(`${basePath}/issues`, { state: "all" });
      // Both products list pull requests from `/issues`; their separate record is what
      // the pull pass imports, so they must not appear here as well.
      return rows(
        values.filter(
          (value) =>
            object(value)?.pull_request === undefined || object(value)?.pull_request === null,
        ),
        parseIssue,
      );
    },
    async pulls() {
      return rows(await page(`${basePath}/pulls`, { state: "all" }), parsePull);
    },
    async comments(number) {
      return rows(await page(`${basePath}/issues/${number}/comments`), parseComment);
    },
    async reviews(number) {
      return rows(await page(`${basePath}/pulls/${number}/reviews`), parseReview);
    },
    async reviewComments(number, reviewIds) {
      let values: unknown[];
      try {
        values = await page(`${basePath}/pulls/${number}/comments`);
      } catch (error) {
        // Forgejo's pull-wide route did not exist in every version; its per-review route
        // is the documented one. A 404 is the only answer worth trying the other way, so
        // a refused credential is reported rather than turned into dozens more requests.
        if (!(error instanceof SourceError) || error.status !== 404) throw error;
        values = [];
        for (const reviewId of reviewIds) {
          values.push(...(await page(`${basePath}/pulls/${number}/reviews/${reviewId}/comments`)));
        }
      }
      return rows(values, parseReviewComment);
    },
  };
}
