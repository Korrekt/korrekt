/**
 * The read side of an import (0068): a Forgejo/Gitea/GitHub repository over the
 * GitHub-compatible v1 API.
 *
 * `fetch` is injectable so the importer's tests never reach the network, and the shapes
 * below are normalised rather than mirrored from either product: Forgejo and GitHub
 * disagree about a few names (`REQUEST_CHANGES`/`CHANGES_REQUESTED`, a comment list
 * versus a count) and the importer should not have to care.
 */

import { rename, unlink } from "node:fs/promises";

import { isVisibility, type Visibility } from "../store/types";

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

export interface SourceRepository {
  fullName: string;
  owner: string;
  name: string;
  description: string;
  homepage: string;
  topics: string[];
  private: boolean;
  /** GitHub's own ladder; absent on a source old enough to send only `private`. */
  visibility?: Visibility;
  archived: boolean;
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

/** The organisation that owns the source repository, when the owner is one (0068). */
export interface SourceOrganisation {
  key: string;
  name: string;
  description: string;
  members: string[];
  /** Owners, where the product exposes them; Forgejo does not, so this may be empty. */
  admins: string[];
}

export interface SourceTeam {
  id: string;
  slug: string;
  name: string;
  description: string;
  members: string[];
  maintainers: string[];
  /** Only teams that can use this repository are imported: a grant here is per repository. */
  permission: "read" | "write" | "admin";
}

export interface SourceCollaborator {
  login: string;
  permission: "read" | "write" | "admin";
}

export interface SourceHook {
  id: string;
  url: string;
  events: string[];
  active: boolean;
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

export interface SourceReleaseAsset {
  id: string;
  name: string;
  /** The source's own byte count. A cross-check only; the file is measured after download. */
  size?: number;
  contentType?: string;
  /**
   * Where the bytes are served. Both products call it `browser_download_url`; a payload
   * that does not name one leaves the asset undownloadable, which is reported per asset.
   */
  downloadUrl?: string;
  createdAt?: number;
  downloadCount?: number;
}

export interface SourceRelease {
  id: string;
  tagName: string;
  /** The source's display name; may be empty, in which case the tag is the name. */
  name: string;
  body: string;
  /** A branch name or commit; `target_commitish` in both products. */
  targetCommitish: string;
  draft: boolean;
  prerelease: boolean;
  createdAt?: number;
  publishedAt?: number;
  updatedAt?: number;
  author?: SourceUser;
  assets: SourceReleaseAsset[];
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
  releases(): Promise<SourceRelease[]>;
  /**
   * Writes one asset's bytes to `path` and returns their measured size.
   *
   * The caller passes the same destination the release API serves from, so an interrupted
   * download can be resumed by finding the file rather than fetching it again. The write
   * is to a sibling `.part` file and renamed into place, so a half-written file is never
   * mistaken for a complete one.
   */
  downloadAsset(
    asset: SourceReleaseAsset,
    path: string,
  ): Promise<{ size: number; contentType: string }>;
  /** The owner as an organisation, or undefined when the owner is a person. */
  organisation(): Promise<SourceOrganisation | undefined>;
  /** Teams of that organisation that can use this repository, with their members. */
  teams(): Promise<SourceTeam[]>;
  collaborators(): Promise<SourceCollaborator[]>;
  hooks(): Promise<SourceHook[]>;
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
 * One asset transfer, not one request header. A release asset can be hundreds of megabytes
 * and a short timeout would report a slow network as a broken source.
 */
const DOWNLOAD_TIMEOUT_MS = 5 * 60_000;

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
    homepage: text(raw.homepage),
    topics: Array.isArray(raw.topics)
      ? raw.topics.filter((topic): topic is string => typeof topic === "string")
      : [],
    private: raw.private === true,
    ...(isVisibility(raw.visibility) ? { visibility: raw.visibility } : {}),
    archived: raw.archived === true,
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

function parseReleaseAsset(raw: Record<string, unknown>): SourceReleaseAsset | undefined {
  const id = count(raw.id);
  const name = text(raw.name);
  if (id === undefined || name === "") return undefined;
  const size = count(raw.size);
  const createdAt = time(raw.created_at);
  const downloadCount = count(raw.download_count);
  const downloadUrl = text(raw.browser_download_url) || text(raw.download_url);
  return {
    id: String(id),
    name,
    ...(size !== undefined ? { size } : {}),
    ...(text(raw.content_type) || text(raw.contentType)
      ? { contentType: text(raw.content_type) || text(raw.contentType) }
      : {}),
    ...(downloadUrl ? { downloadUrl } : {}),
    ...(createdAt !== undefined ? { createdAt } : {}),
    ...(downloadCount !== undefined ? { downloadCount } : {}),
  };
}

/**
 * A release as both products serialise it.
 *
 * `assets` is absent when the payload did not carry the list rather than empty; the client
 * then asks the per-release asset route, which is Forgejo's documented shape and GitHub's
 * `assets_url`. Treating "absent" as "none" would silently drop every asset on a source
 * that only lists them there.
 */
function parseRelease(
  raw: Record<string, unknown>,
): (Omit<SourceRelease, "assets"> & { assets?: SourceReleaseAsset[] }) | undefined {
  const id = count(raw.id);
  const tagName = text(raw.tag_name);
  if (id === undefined || tagName === "") return undefined;
  const createdAt = time(raw.created_at);
  const publishedAt = time(raw.published_at);
  const updatedAt = time(raw.updated_at);
  const author = user(raw.author) ?? user(raw.user);
  const assets = Array.isArray(raw.assets)
    ? raw.assets
        .map((value) => object(value))
        .filter((value): value is Record<string, unknown> => value !== undefined)
        .map(parseReleaseAsset)
        .filter((value): value is SourceReleaseAsset => value !== undefined)
    : undefined;
  return {
    id: String(id),
    tagName,
    name: text(raw.name),
    body: text(raw.body),
    targetCommitish: text(raw.target_commitish),
    draft: raw.draft === true,
    prerelease: raw.prerelease === true,
    ...(createdAt !== undefined ? { createdAt } : {}),
    ...(publishedAt !== undefined ? { publishedAt } : {}),
    ...(updatedAt !== undefined ? { updatedAt } : {}),
    ...(author ? { author } : {}),
    ...(assets ? { assets } : {}),
  };
}

/** GitHub's five role names and Forgejo's three, on the way to the three this forge has. */
function sourcePermission(value: unknown): "read" | "write" | "admin" {
  if (value === "admin") return "admin";
  if (value === "push" || value === "write" || value === "maintain") return "write";
  return "read";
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
    async releases() {
      const values = await page(`${basePath}/releases`);
      const releases: SourceRelease[] = [];
      for (const value of values) {
        const raw = object(value);
        if (!raw) continue;
        const parsed = parseRelease(raw);
        if (!parsed) continue;
        // A payload that did not carry the list is asked for its assets explicitly. An
        // empty list in the payload is a real "no assets" and costs no request.
        const assets =
          parsed.assets ??
          rows(await page(`${basePath}/releases/${parsed.id}/assets`), parseReleaseAsset);
        releases.push({ ...parsed, assets });
      }
      return releases;
    },
    async downloadAsset(asset, path) {
      if (!asset.downloadUrl) {
        throw new SourceError(`the source did not name a download URL for asset "${asset.name}"`);
      }
      // A relative URL is resolved against the API root; both products usually give an
      // absolute one, but a reverse proxy rewriting the host should still work.
      const url = new URL(asset.downloadUrl, apiBase);
      let response: Response;
      try {
        response = await doFetch(url.toString(), {
          method: "GET",
          headers: {
            Accept: "*/*",
            Authorization: `token ${options.token}`,
            "User-Agent": "korrekt-import",
          },
          signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
          // A cross-origin redirect (GitHub sends the bytes to a signed storage host)
          // drops `Authorization` per the fetch spec, which is what makes it work: the
          // signature is the credential, and the source token is not handed to storage.
          redirect: "follow",
        });
      } catch (error) {
        throw new SourceError(
          `asset "${asset.name}" could not be reached: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
      if (!response.ok) {
        const detail = (await response.text().catch(() => "")).trim().slice(0, 300);
        throw new SourceError(
          `the source answered ${response.status} for asset "${asset.name}"${
            detail ? `: ${detail}` : ""
          }`,
          response.status,
        );
      }
      const contentType =
        response.headers.get("content-type") || asset.contentType || "application/octet-stream";
      // Written beside the destination and renamed: a killed process leaves `.part`, which
      // the caller does not mistake for a finished asset.
      const partial = `${path}.part`;
      let size: number;
      try {
        size = await Bun.write(partial, response);
        await rename(partial, path);
      } catch (error) {
        await unlink(partial).catch(() => {});
        throw new SourceError(
          `asset "${asset.name}" could not be written to ${path}: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
      return { size, contentType };
    },
    async organisation() {
      let raw: Record<string, unknown> | undefined;
      try {
        raw = object((await request(`/orgs/${encodeURIComponent(owner)}`)).body);
      } catch (error) {
        // A 404 is the honest answer for a personal owner: there is no organisation.
        if (error instanceof SourceError && error.status === 404) return undefined;
        throw error;
      }
      if (!raw) return undefined;
      const key = text(raw.login) || text(raw.username) || owner;
      const members = rows(await page(`/orgs/${encodeURIComponent(owner)}/members`), (entry) =>
        user(entry),
      ).map((entry) => entry.login);
      let admins: string[] = [];
      try {
        // GitHub understands `role=admin`; Forgejo answers the same member list, so the
        // filter is a no-op there and the importer asks for an admin explicitly.
        admins = rows(
          await page(`/orgs/${encodeURIComponent(owner)}/members`, { role: "admin" }),
          (entry) => user(entry),
        ).map((entry) => entry.login);
      } catch {
        admins = [];
      }
      return {
        key,
        name: text(raw.name) || text(raw.full_name) || key,
        description: text(raw.description),
        members,
        admins,
      };
    },
    async teams() {
      let values: unknown[];
      try {
        values = await page(`/orgs/${encodeURIComponent(owner)}/teams`);
      } catch (error) {
        // A token that cannot read the organisation's teams is not a reason to abandon
        // the repository import; the report says nothing arrived.
        if (error instanceof SourceError && (error.status === 403 || error.status === 404)) {
          return [];
        }
        throw error;
      }
      const teams: SourceTeam[] = [];
      for (const value of values) {
        const raw = object(value);
        if (!raw) continue;
        const id = text(raw.id) || text(raw.slug);
        const slug =
          text(raw.slug) ||
          text(raw.name)
            .toLowerCase()
            .replace(/[^a-z0-9._-]+/g, "-");
        if (!id || !slug) continue;
        let repos: unknown[] = [];
        try {
          repos = await page(`/teams/${encodeURIComponent(id)}/repos`);
        } catch {
          // The team's repository list is what decides whether it matters here. A refusal
          // means "unknown", and importing a grant nobody asked for is worse than none.
          continue;
        }
        const usesRepository = repos.some(
          (entry) =>
            text(object(entry)?.full_name).toLowerCase() === options.repository.toLowerCase(),
        );
        if (!usesRepository) continue;
        const members = rows(await page(`/teams/${encodeURIComponent(id)}/members`), (entry) =>
          user(entry),
        ).map((entry) => entry.login);
        let maintainers: string[] = [];
        try {
          maintainers = rows(
            await page(`/teams/${encodeURIComponent(id)}/members`, { role: "maintainer" }),
            (entry) => user(entry),
          ).map((entry) => entry.login);
        } catch {
          maintainers = [];
        }
        teams.push({
          id,
          slug,
          name: text(raw.name) || slug,
          description: text(raw.description),
          members,
          maintainers,
          permission: sourcePermission(raw.permission),
        });
      }
      return teams;
    },
    async collaborators() {
      const values = await page(`${basePath}/collaborators`);
      const collaborators: SourceCollaborator[] = [];
      for (const value of values) {
        const raw = object(value);
        const login = raw ? text(raw.login) : "";
        if (!raw || !login) continue;
        let permissions = object(raw.permissions);
        if (!permissions) {
          // The list does not carry a role in every product version; the single-record
          // route does, and it is one request per collaborator rather than a guess.
          try {
            permissions = object(
              (await request(`${basePath}/collaborators/${encodeURIComponent(login)}`)).body,
            )?.permissions as Record<string, unknown> | undefined;
          } catch {
            permissions = undefined;
          }
        }
        const permission = permissions
          ? sourcePermission(
              permissions.admin === true
                ? "admin"
                : permissions.maintain === true || permissions.push === true
                  ? "write"
                  : "read",
            )
          : "read";
        collaborators.push({ login, permission });
      }
      return collaborators;
    },
    async hooks() {
      const values = await page(`${basePath}/hooks`);
      const hooks: SourceHook[] = [];
      for (const value of values) {
        const raw = object(value);
        if (!raw) continue;
        const config = object(raw.config);
        const url = config ? text(config.url) : "";
        if (!url) continue;
        const events = Array.isArray(raw.events)
          ? raw.events.filter((entry): entry is string => typeof entry === "string")
          : [];
        hooks.push({
          id: text(String(raw.id ?? "")),
          url,
          events,
          active: raw.active !== false,
        });
      }
      return hooks;
    },
  };
}
