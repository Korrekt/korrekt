/**
 * A timestamp the way a person reads it: "3 hours ago", with the exact moment in the
 * `title` and in `datetime` for anything that needs to parse it.
 */
export function RelativeTime(props: { value?: string | number }) {
  if (props.value === undefined || props.value === null) return <span>—</span>;
  const date = new Date(props.value);
  if (Number.isNaN(date.getTime())) return <span>—</span>;

  const seconds = Math.round((Date.now() - date.getTime()) / 1000);
  const ahead = seconds < 0;
  const elapsed = Math.abs(seconds);

  let label: string;
  if (elapsed < 45) {
    label = "just now";
  } else if (elapsed < 3600) {
    const minutes = Math.round(elapsed / 60);
    label = `${ahead ? "in " : ""}${minutes} minute${minutes === 1 ? "" : "s"}${ahead ? "" : " ago"}`;
  } else if (elapsed < 86_400) {
    const hours = Math.round(elapsed / 3600);
    label = `${ahead ? "in " : ""}${hours} hour${hours === 1 ? "" : "s"}${ahead ? "" : " ago"}`;
  } else if (elapsed < 15 * 86_400) {
    const days = Math.round(elapsed / 86_400);
    label = `${ahead ? "in " : ""}${days} day${days === 1 ? "" : "s"}${ahead ? "" : " ago"}`;
  } else {
    label = date.toISOString().slice(0, 10);
  }

  return (
    <time datetime={date.toISOString()} title={date.toISOString()}>
      {label}
    </time>
  );
}

/**
 * An age for a 36px row. The console rows draw `anner · 3d`, and the sentence form
 * ("13 hours ago") spends ~65px of a row whose title needs it — the difference between a
 * title that fits and one that ends in an ellipsis. The record pane keeps the sentence,
 * where there is room for it; the exact moment is in `title` and `datetime` either way.
 */
export function CompactTime(props: { value?: string | number }) {
  if (props.value === undefined || props.value === null) return <span>—</span>;
  const date = new Date(props.value);
  if (Number.isNaN(date.getTime())) return <span>—</span>;

  const seconds = Math.round((Date.now() - date.getTime()) / 1000);
  const ahead = seconds < 0;
  const elapsed = Math.abs(seconds);

  let label: string;
  if (elapsed < 60) label = "now";
  else if (elapsed < 3600) label = `${Math.round(elapsed / 60)}m`;
  else if (elapsed < 86_400) label = `${Math.round(elapsed / 3600)}h`;
  else if (elapsed < 7 * 86_400) label = `${Math.round(elapsed / 86_400)}d`;
  else if (elapsed < 30 * 86_400) label = `${Math.round(elapsed / (7 * 86_400))}w`;
  else if (elapsed < 365 * 86_400) label = `${Math.round(elapsed / (30 * 86_400))}mo`;
  else label = `${Math.round(elapsed / (365 * 86_400))}y`;

  return (
    <time datetime={date.toISOString()} title={date.toISOString()}>
      {ahead ? `in ${label}` : label}
    </time>
  );
}

/** A job or run took this long. Seconds below a minute; `—` when it never finished. */
export function Duration(props: { from?: string | null; to?: string | null }) {
  if (!props.from) return <span class="duration">—</span>;
  const start = new Date(props.from).getTime();
  const end = props.to ? new Date(props.to).getTime() : Date.now();
  if (Number.isNaN(start) || Number.isNaN(end) || end < start) return <span>—</span>;
  const seconds = Math.round((end - start) / 1000);
  const label =
    seconds < 60
      ? `${seconds}s`
      : seconds < 3600
        ? `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, "0")}s`
        : `${Math.floor(seconds / 3600)}h ${String(Math.floor((seconds % 3600) / 60)).padStart(2, "0")}m`;
  return <span class="duration">{props.to ? label : `${label} so far`}</span>;
}
