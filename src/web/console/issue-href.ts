import type { ConsoleView } from "./views-data";

/**
 * The console's addresses. A view is a URL (0097), so every link a view draws carries the
 * view it was drawn in: switching a page must not be the only way to stay on it.
 */
interface IssueQuery {
  /** The repository's console, `/${owner}/${name}`; absent on the cross-repository page. */
  base?: string;
  /**
   * The page the list lives on, when it is not `${base}/issues`. The console spans
   * repositories on `/issues` (0112); a repository console leaves this out.
   */
  list?: string;
  state: string;
  label?: string;
  assignee?: string;
  /** The rail's milestone filter, when the address named one. */
  milestone?: string;
  /**
   * The page that spans repositories has one filter language — the search dialect — so
   * every link it draws carries the reader's `q` (0112). A repository console's rail
   * writes `labels=` and `assignee=` instead, because it has one repository to narrow.
   */
  q?: string;
  sort?: string;
  /** `issues` is the default arrangement, so it is what an absent parameter means. */
  view?: ConsoleView;
  /** Which board `?view=board` reads; only meaningful for that view. */
  board?: string | number | null;
}

function writeFilters(params: URLSearchParams, props: IssueQuery) {
  if (props.state !== "open") params.set("state", props.state);
  if (props.q) params.set("q", props.q);
  if (props.label) params.set("labels", props.label);
  if (props.assignee) params.set("assignee", props.assignee);
  if (props.milestone) params.set("milestone", props.milestone);
  if (props.sort) params.set("sort", props.sort);
  if (props.view && props.view !== "issues") params.set("view", props.view);
  if (props.view === "board" && props.board !== undefined && props.board !== null) {
    params.set("board", String(props.board));
  }
}

/**
 * A query string a reader can read. `URLSearchParams` writes form-urlencoded, which escapes
 * `:` and `/` — legal in a query and the dialect's own punctuation, so a filter link would
 * say `q=label%3Abug` where the box it fills says `label:bug`. `#` stays encoded, because an
 * unencoded one would end the query and start a fragment.
 */
function readably(params: URLSearchParams): string {
  return params.toString().replace(/%3A/gi, ":").replace(/%2F/gi, "/").replace(/%40/gi, "@");
}

/** The page the list is drawn on: the repository's console unless the address said otherwise. */
function pageOf(props: IssueQuery): string {
  if (props.list) return props.list;
  return props.base ? `${props.base}/issues` : "/issues";
}

/** The list itself, with the filters the reader chose and no selection. */
export function issueListHref(props: IssueQuery) {
  const params = new URLSearchParams();
  writeFilters(params, props);
  const page = pageOf(props);
  const query = params.toString();
  return query ? `${page}?${query}` : page;
}

/**
 * One row per issue. The href is the same list with a different selection.
 *
 * A list that spans repositories names the repository in the selection (`owner/name#12`),
 * because two repositories number their issues independently (0112). `#` would end the
 * query and start a fragment, so it is percent-encoded by `URLSearchParams`; the slash in
 * `owner/name` is legal in a query and stays.
 */
export function issueHref(props: IssueQuery & { number: number; selected?: string }) {
  const params = new URLSearchParams({ selected: props.selected ?? String(props.number) });
  writeFilters(params, props);
  return `${pageOf(props)}?${params.toString()}`;
}
