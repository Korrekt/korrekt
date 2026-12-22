import type { PullRecord, RecordFilter, RecordOrder } from "../../../store/types";

/** Everything the pull list narrows and orders by, parsed once. */
export interface PullListQuery {
  filter: RecordFilter;
  order: RecordOrder;
  /** False when SQL cannot answer this query exactly; the scan is then the answer. */
  expressible: boolean;
}

const PULL_LIST_PARAMS = new Set([
  "state",
  "head",
  "base",
  "sort",
  "direction",
  "page",
  "per_page",
]);

export function pullListQuery(query: Record<string, string | undefined>): PullListQuery {
  const state = query.state ?? "open";
  // GitHub's `closed` bucket also holds merged pulls, and the list route has always read
  // it that way — "not open", not "state equals closed".
  const filter: RecordFilter =
    state === "all" ? {} : state === "closed" ? { stateNot: "open" } : { state };

  const head = query.head;
  if (head) {
    const branch = head.includes(":") ? head.slice(head.indexOf(":") + 1) : head;
    filter.head = branch;
  }
  if (query.base) filter.base = query.base;

  const sort = query.sort ?? "created";
  const order: RecordOrder = {
    field: sort === "updated" ? "updatedAt" : "createdAt",
    direction: query.direction === "asc" ? "asc" : "desc",
  };

  return {
    filter,
    order,
    expressible: Object.keys(query).every((name) => PULL_LIST_PARAMS.has(name)),
  };
}

/**
 * The list the route answered before the store could narrow: filter in memory, then sort
 * with the original comparator. Also the reference the paged path must equal.
 */
export function selectPulls(items: readonly PullRecord[], query: PullListQuery): PullRecord[] {
  const { filter } = query;
  // Only the fields `pullListQuery` reads: a pull list has never honoured `labels`,
  // `creator` or `assignee`, and a filter it did not apply before must not start applying
  // one now.
  const selected = items.filter((pull) => {
    if (filter.state !== undefined && pull.state !== filter.state) return false;
    if (filter.stateNot !== undefined && pull.state === filter.stateNot) return false;
    if (filter.head !== undefined && pull.headRef !== filter.head) return false;
    if (filter.base !== undefined && pull.baseRef !== filter.base) return false;
    return true;
  });

  const direction = query.order.direction === "asc" ? 1 : -1;
  const key = query.order.field === "updatedAt" ? "updatedAt" : "createdAt";
  return [...selected].sort((left, right) => {
    const value = left[key] - right[key];
    return value === 0 ? 0 : value > 0 ? direction : -direction;
  });
}
