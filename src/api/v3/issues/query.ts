import type { IssueRecord, RecordFilter, RecordOrder } from "../../../store/types";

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
export function issueListQuery(query: Record<string, string | undefined>): IssueListQuery {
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
