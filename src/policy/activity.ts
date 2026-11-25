import type { ApiDeps } from "../api/v3/helpers";
import type { AtomEntry } from "../lib/atom";
import { visibilityOf, type RepositoryMeta } from "../store/types";

/**
 * Feed activity, from the records a repository already holds (0084).
 *
 * There is no event table, and adding one to serve a feed would be a second history that
 * can disagree with the first. A feed entry is therefore a record the store has: an issue,
 * a pull or a release, newest first. A commit feed is the Git log, not Atom, and is not
 * invented here.
 */
export const FEED_ENTRIES = 50;
/** How far back a feed looks before sorting: a page of the newest records per repository. */
const SCAN_PER_REPO = 200;
/** A feed over more repositories than this is not a feed anybody reads. */
export const FEED_REPOSITORIES = 100;

export interface ActivityFilter {
  /** Only records this login wrote. */
  login?: string;
  /** Only repositories a reader with no credential may see. */
  publicOnly?: boolean;
  /** Logins whose records are left out: the people the reader blocked (0087). */
  hide?: string[];
}

export interface ActivityItem extends AtomEntry {
  repository: string;
  /** Who wrote it, for the feed's author element. */
  login: string;
}

function excerpt(body: string): string {
  const text = body.replace(/\s+/g, " ").trim();
  return text.length > 280 ? `${text.slice(0, 277)}…` : text;
}

/**
 * One repository's newest records, in feed shape.
 *
 * Pulls are drawn from the pulls collection, which is where their titles and bodies live;
 * the issue view of a pull is a projection, not a second record.
 */
export async function repositoryActivity(
  deps: ApiDeps,
  meta: RepositoryMeta,
  filter: ActivityFilter = {},
): Promise<ActivityItem[]> {
  if (filter.publicOnly && visibilityOf(meta) !== "public") return [];
  const repo = deps.store.repo(meta.key);
  const base = deps.publicUrl.replace(/\/+$/, "");
  const items: ActivityItem[] = [];
  const matches = (login: string) =>
    (filter.login === undefined || filter.login === login) && !(filter.hide ?? []).includes(login);

  for (const issue of (await repo.issues.list()).slice(-SCAN_PER_REPO)) {
    if (!matches(issue.author.login)) continue;
    items.push({
      id: `${base}/${meta.key}/issues/${issue.number}`,
      title: `#${issue.number} ${issue.title}`,
      updated: issue.updatedAt,
      link: `${base}/${meta.key}/issues/${issue.number}`,
      summary: excerpt(issue.body),
      author: issue.author.login,
      login: issue.author.login,
      repository: meta.key,
    });
  }
  for (const pull of (await repo.pulls.list()).slice(-SCAN_PER_REPO)) {
    if (!matches(pull.author.login)) continue;
    items.push({
      id: `${base}/${meta.key}/pull/${pull.number}`,
      title: `#${pull.number} ${pull.title}`,
      updated: pull.updatedAt,
      link: `${base}/${meta.key}/pull/${pull.number}`,
      summary: excerpt(pull.body),
      author: pull.author.login,
      login: pull.author.login,
      repository: meta.key,
    });
  }
  for (const release of (await repo.releases.list()).slice(-SCAN_PER_REPO)) {
    if (release.draft) continue;
    if (!matches(release.author.login)) continue;
    const at = release.publishedAt ?? release.createdAt;
    items.push({
      id: `${base}/${meta.key}/releases/tag/${encodeURIComponent(release.tagName)}`,
      title: release.name || release.tagName,
      updated: at,
      link: `${base}/${meta.key}/releases/tag/${encodeURIComponent(release.tagName)}`,
      summary: excerpt(release.body),
      author: release.author.login,
      login: release.author.login,
      repository: meta.key,
    });
  }
  return items;
}

/** The newest entries across several repositories, capped. */
export async function activityFeed(
  deps: ApiDeps,
  metas: RepositoryMeta[],
  filter: ActivityFilter = {},
): Promise<ActivityItem[]> {
  const items: ActivityItem[] = [];
  for (const meta of metas.slice(0, FEED_REPOSITORIES)) {
    items.push(...(await repositoryActivity(deps, meta, filter)));
  }
  return items.sort((left, right) => right.updated - left.updated).slice(0, FEED_ENTRIES);
}
