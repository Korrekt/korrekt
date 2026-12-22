import { queryValues, type SearchQuery } from "../../../lib/search-query";
import { mentionsOf } from "../../../policy/mentions";
import { type Collection, type Versioned } from "../../../store/types";
import { apiUrl, htmlUrl, iso, nodeId, numericId, userJson, type ApiDeps } from "../helpers";

/**
 * `@login` references in a body or comment, for `mentions:`.
 *
 * 0105 decides what a mention is — not a fenced block, not a code span, not an address —
 * and this is that decision rather than a second copy of it: what a search finds and what a
 * notification says have to be the same set.
 */
export function mentionedLogins(text: string): string[] {
  return mentionsOf(text);
}

/** Whether a repository key passes the `repo:` pre-filter, so the scan stays small. */
export function repoAllowed(query: SearchQuery, key: string): boolean {
  const { positive, negative } = queryValues(query, "repo");
  const lower = key.toLowerCase();
  if (negative.some((value) => value.toLowerCase() === lower)) return false;
  return positive.length === 0 || positive.some((value) => value.toLowerCase() === lower);
}

export async function issueSearchJson(
  deps: ApiDeps,
  repo: string,
  issue: {
    number: number;
    title: string;
    body: string;
    state: string;
    author: { login: string };
    labels: string[];
    assignees: string[];
    createdAt: number;
    updatedAt: number;
    closedAt?: number;
  },
  pull?: boolean,
  commentCount = 0,
) {
  const url = apiUrl(deps, `/repos/${repo}/issues/${issue.number}`);
  return {
    url,
    repository_url: apiUrl(deps, `/repos/${repo}`),
    labels_url: `${url}/labels{/name}`,
    comments_url: `${url}/comments`,
    events_url: `${url}/events`,
    html_url: htmlUrl(deps, `/${repo}/${pull ? "pull" : "issues"}/${issue.number}`),
    id: numericId(`${pull ? "pull" : "issue"}:${repo}:${issue.number}`),
    node_id: nodeId(pull ? "PullRequest" : "Issue", `${repo}#${issue.number}`),
    number: issue.number,
    title: issue.title,
    user: await userJson(deps, issue.author.login),
    labels: issue.labels.map((name) => ({
      id: numericId(`label:${repo}:${name}`),
      name,
      color: "ededed",
      default: false,
      description: "",
    })),
    // A merged pull request is closed, as GitHub reports it; `merged_at` is what says
    // it merged, and `is:merged` is handled by the query matcher.
    state: issue.state === "open" ? "open" : "closed",
    locked: false,
    assignee: issue.assignees[0] ? await userJson(deps, issue.assignees[0]) : null,
    assignees: await Promise.all(issue.assignees.map((login) => userJson(deps, login))),
    milestone: null,
    comments: commentCount,
    created_at: iso(issue.createdAt),
    updated_at: iso(issue.updatedAt),
    closed_at: issue.closedAt ? iso(issue.closedAt) : null,
    body: issue.body,
    ...(pull
      ? {
          pull_request: {
            url: apiUrl(deps, `/repos/${repo}/pulls/${issue.number}`),
            html_url: htmlUrl(deps, `/${repo}/pull/${issue.number}`),
            diff_url: apiUrl(deps, `/repos/${repo}/pulls/${issue.number}.diff`),
            patch_url: apiUrl(deps, `/repos/${repo}/pulls/${issue.number}.patch`),
          },
        }
      : {}),
  };
}

export interface CodeFilters {
  text: string;
  repo?: string;
  path?: string;
}

export function parseCodeQuery(raw: string): CodeFilters {
  const filters: CodeFilters = { text: "" };
  const words: string[] = [];
  for (const part of raw.split(/\s+/)) {
    if (part === "") continue;
    const [qualifier, ...rest] = part.split(":");
    const value = rest.join(":");
    if (value && qualifier === "repo") filters.repo = value;
    else if (value && qualifier === "path") filters.path = value.toLowerCase();
    else if (value && qualifier === "language") {
      // Language is a hint; the scan is textual, so it does not narrow files.
    } else words.push(part);
  }
  filters.text = words.join(" ").toLowerCase();
  return filters;
}

/**
 * A window of the file around a match, 120 characters either side and cut on whitespace:
 * a fragment that begins mid-word reads as a fault in the page, not in the file. `start`
 * is where the window sits in the text, so the match indices beside it stay true.
 */
export function snippet(
  text: string,
  index: number,
  length: number,
): { text: string; start: number } {
  let start = Math.max(0, index - 120);
  let end = Math.min(text.length, index + length + 120);
  if (start > 0) {
    const lead = text.slice(start, index).match(/\s+\S/);
    if (lead?.index !== undefined) start += lead.index + lead[0].length - 1;
  }
  if (end < text.length) {
    const boundary = text.slice(index + length, end).search(/\s\S*$/);
    if (boundary !== -1) end = index + length + boundary;
  }
  return { text: text.slice(start, end), start };
}

/** Bounds every scan (D27): an index can come later, a runaway query cannot. */
export const MAX_RESULTS = 100;
export const MAX_COMMITS = 500;
export const MAX_FILES = 500;
export const MAX_BYTES = 8 * 1024 * 1024;
export const MAX_FILE_BYTES = 256 * 1024;

/**
 * Fetch the candidates the index nominated. A broad term can name most of a repository,
 * and then one scan beats thousands of point reads; a selective term is the other way.
 */
export async function loadSome<T extends Versioned>(
  collection: Collection<T>,
  ids: Set<string> | undefined,
): Promise<T[]> {
  if (ids === undefined) return collection.list();
  if (ids.size === 0) return [];
  // A term that appears everywhere nominates most of the repository; one ordered read
  // is then cheaper than the chunks. A selective term is the other way round.
  if (ids.size > 20_000) return (await collection.list()).filter((record) => ids.has(record.id));
  return collection.listByIds([...ids]);
}

export interface ThreadEntry {
  texts: string[];
  mentions: string[];
}

export function addThread(
  map: Map<string, ThreadEntry>,
  kind: "issue" | "pull",
  number: number,
  body: string,
  author: string,
  viewer: string,
): void {
  const key = `${kind}:${number}`;
  const entry = map.get(key) ?? { texts: [], mentions: [] };
  entry.texts.push(body);
  // A mention only counts when somebody else wrote it: your own words do not put
  // the subject on your status page.
  if (author.toLowerCase() !== viewer.toLowerCase()) {
    entry.mentions.push(...mentionedLogins(body));
  }
  map.set(key, entry);
}

export function threadOf(
  map: Map<string, ThreadEntry>,
  kind: "issue" | "pull",
  number: number,
): ThreadEntry {
  return map.get(`${kind}:${number}`) ?? { texts: [], mentions: [] };
}
