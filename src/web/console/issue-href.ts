import type { ConsoleView } from "./views-data";

/**
 * The console's addresses. A view is a URL (0097), so every link a view draws carries the
 * view it was drawn in: switching a page must not be the only way to stay on it.
 */
interface IssueQuery {
  base: string;
  state: string;
  label?: string;
  assignee?: string;
  /** The rail's milestone filter, when the address named one. */
  milestone?: string;
  sort?: string;
  /** `issues` is the default arrangement, so it is what an absent parameter means. */
  view?: ConsoleView;
  /** Which board `?view=board` reads; only meaningful for that view. */
  board?: string | number | null;
}

function writeFilters(params: URLSearchParams, props: IssueQuery) {
  if (props.state !== "open") params.set("state", props.state);
  if (props.label) params.set("labels", props.label);
  if (props.assignee) params.set("assignee", props.assignee);
  if (props.milestone) params.set("milestone", props.milestone);
  if (props.sort) params.set("sort", props.sort);
  if (props.view && props.view !== "issues") params.set("view", props.view);
  if (props.view === "board" && props.board !== undefined && props.board !== null) {
    params.set("board", String(props.board));
  }
}

/** The list itself, with the filters the reader chose and no selection. */
export function issueListHref(props: IssueQuery) {
  const params = new URLSearchParams();
  writeFilters(params, props);
  const query = params.toString();
  return query ? `${props.base}/issues?${query}` : `${props.base}/issues`;
}

/** One row per issue. The href is the same list with a different selection. */
export function issueHref(props: IssueQuery & { number: number }) {
  const params = new URLSearchParams({ selected: String(props.number) });
  writeFilters(params, props);
  return `${props.base}/issues?${params.toString()}`;
}
