/**
 * The client itself: one paginated, authorised request path shared by every resource.
 *
 * `fetch` is injectable so the importer's tests never reach the network (0068).
 */

import { SourceError, apiBaseFrom, object } from "./shared";
import { MAX_PAGES, PAGE_SIZE, REQUEST_TIMEOUT_MS } from "./shared";
import {
  parseComment,
  parseIssue,
  parseLabel,
  parseMilestone,
  parsePull,
  parseRelease,
  parseReleaseAsset,
  parseRepository,
  parseReview,
  parseReviewComment,
} from "./parse";
import {
  sourceCollaborators,
  sourceHooks,
  sourceOrganisation,
  sourceTeams,
  downloadAsset,
} from "./resources";
import type { FetchLike, SourceClient, SourceRelease } from "./types";

export interface SourceClientOptions {
  /** The source instance or API URL, as an administrator typed it. */
  from: string;
  token: string;
  /** `owner/name` on the source. */
  repository: string;
  fetch?: FetchLike;
}

/** What one client hands to the resource modules: the same request path, nothing global. */
export interface SourceRequests {
  readonly apiBase: string;
  readonly token: string;
  readonly fetch: FetchLike;
  /** `owner/name` as the administrator typed it; a team's grants are compared against it. */
  readonly repository: string;
  request(
    path: string,
    query?: Record<string, string>,
  ): Promise<{ body: unknown; headers: Headers }>;
  page(path: string, query?: Record<string, string>): Promise<unknown[]>;
  rows<T>(values: unknown[], parse: (raw: Record<string, unknown>) => T | undefined): T[];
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

  const requests: SourceRequests = {
    apiBase,
    token: options.token,
    fetch: doFetch,
    repository: options.repository,
    request,
    page,
    rows,
  };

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
    downloadAsset: (asset, path) => downloadAsset(requests, asset, path),
    organisation: () => sourceOrganisation(requests, owner),
    teams: () => sourceTeams(requests, owner),
    collaborators: () => sourceCollaborators(requests, basePath),
    hooks: () => sourceHooks(requests, basePath),
  };
}
