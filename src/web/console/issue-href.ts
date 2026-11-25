/** The list itself, with the filters the reader chose and no selection. */
export function issueListHref(props: {
  base: string;
  state: string;
  label?: string;
  assignee?: string;
}) {
  const params = new URLSearchParams();
  if (props.state !== "open") params.set("state", props.state);
  if (props.label) params.set("labels", props.label);
  if (props.assignee) params.set("assignee", props.assignee);
  const query = params.toString();
  return query ? `${props.base}/issues?${query}` : `${props.base}/issues`;
}

/** One row per issue. The href is the same list with a different selection. */
export function issueHref(props: {
  base: string;
  state: string;
  label?: string;
  assignee?: string;
  number: number;
}) {
  const params = new URLSearchParams({ selected: String(props.number) });
  if (props.state !== "open") params.set("state", props.state);
  if (props.label) params.set("labels", props.label);
  if (props.assignee) params.set("assignee", props.assignee);
  return `${props.base}/issues?${params.toString()}`;
}
