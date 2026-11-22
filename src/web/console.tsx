import type { Child } from "hono/jsx";

import { Icon, type IconName } from "./icons";
import {
  Avatar,
  Empty,
  Markdown,
  RelativeTime,
  labelStyle,
  type IssueSummary,
  type RepoSummary,
} from "./pages";
import { PaneState, type PaneFailure } from "./panes";

/**
 * The console view (D51).
 *
 * Not a page with a wide table: three panes on one screen, the record you picked in the
 * middle and the record itself on the right. Selection is a query parameter, so the view
 * works with scripting off, a link is shareable, and the list never disappears while you
 * read. Nothing here is specific to issues or pulls — the shell takes three panes and a
 * status line, and each page fills them with its own thing.
 *
 * The markup is the framework's console (`docs/contributor/design/mocks/console-*.html`),
 * so the product cannot drift from its own reference one class at a time.
 */

export interface ConsoleShellProps {
  rail: Child;
  bar: Child;
  tabs?: Child;
  list: Child;
  /** The middle pane's own class: the code page adds `.code` so each child is a line. */
  listClass?: string;
  /** Pull requests want the wider rail and record pane the mock draws (`console--wide`). */
  wide?: boolean;
  side: Child;
  foot: Child;
}

export function ConsoleShell(props: ConsoleShellProps) {
  return (
    <div class={props.wide ? "console console--wide" : "console"}>
      <aside class="console-rail" aria-label="Filters">
        {props.rail}
      </aside>
      <section class="console-main" aria-label="Records">
        <div class="console-bar">{props.bar}</div>
        {props.tabs ? <div class="console-tabs">{props.tabs}</div> : null}
        <div class={props.listClass ? `console-list ${props.listClass}` : "console-list"}>
          {props.list}
        </div>
      </section>
      <aside class="console-side" aria-label="Record">
        {props.side}
      </aside>
      <footer class="console-foot" role="status">
        {props.foot}
      </footer>
    </div>
  );
}

/** Open/closed counts for the rail and the tabs, computed once from the rows on screen. */
function tally<T extends { state: string }>(rows: T[]) {
  let open = 0;
  let closed = 0;
  for (const row of rows) {
    if (row.state === "open") open += 1;
    else closed += 1;
  }
  return { open, closed };
}

function countBy<T>(rows: T[], key: (row: T) => string | undefined | null) {
  const counts = new Map<string, number>();
  for (const row of rows) {
    const value = key(row);
    if (!value) continue;
    counts.set(value, (counts.get(value) ?? 0) + 1);
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1]);
}

/**
 * Label names with their first colour, most-used first. The rail draws the mock's coloured
 * dot from the repository's own label colour rather than a fixed palette it does not have.
 */
function tallyLabels(issues: IssueSummary[]) {
  const counts = new Map<string, { count: number; color: string }>();
  for (const issue of issues) {
    for (const label of issue.labels) {
      const entry = counts.get(label.name) ?? { count: 0, color: label.color };
      entry.count += 1;
      counts.set(label.name, entry);
    }
  }
  return [...counts.entries()].sort((a, b) => b[1].count - a[1].count);
}

/** The framework's pill for a record; a draft pull is a state of its own in the mock. */
function statePill(state: string, draft = false) {
  if (draft) return "pill pill--draft";
  if (state === "merged") return "pill pill--merged";
  if (state === "closed") return "pill pill--shut";
  return "pill pill--open";
}

function stateWord(state: string, draft = false) {
  if (draft) return "Draft";
  if (state === "merged") return "Merged";
  if (state === "closed") return "Closed";
  return "Open";
}

/** The glyph in a `.crow`: colour carries the state, and the label says it in words too. */
function stateGlyph(state: string): { class: string; name: IconName; label: string } {
  if (state === "merged") {
    return { class: "state state--merged state__icon", name: "merged", label: "Merged" };
  }
  if (state === "closed") {
    return { class: "state state--shut state__icon", name: "shut", label: "Closed" };
  }
  return { class: "state state--open state__icon", name: "open", label: "Open" };
}

function ViewSwitch(props: { page: string; console: string; view: "page" | "console" }) {
  return (
    <div class="view-switch" role="group" aria-label="View">
      <a href={props.page} aria-current={props.view === "page" ? "page" : undefined}>
        Page
      </a>
      <a href={props.console} aria-current={props.view === "console" ? "page" : undefined}>
        Console
      </a>
    </div>
  );
}

/** One row per issue. The href is the same list with a different selection. */
function issueHref(props: {
  base: string;
  state: string;
  label?: string;
  assignee?: string;
  number: number;
}) {
  const params = new URLSearchParams({ view: "console", selected: String(props.number) });
  if (props.state !== "open") params.set("state", props.state);
  if (props.label) params.set("labels", props.label);
  if (props.assignee) params.set("assignee", props.assignee);
  return `${props.base}/issues?${params.toString()}`;
}

export function IssueConsolePage(props: {
  repo: RepoSummary & { full_name: string; default_branch: string };
  issues: IssueSummary[];
  state: string;
  label?: string;
  assignee?: string;
  selected: (IssueSummary & { body?: string }) | null;
  canWrite?: boolean;
  /** This page's own address, so a failed pane retries exactly the read that failed. */
  href: string;
  /** The list read answered 5xx; its row of the rail and the list itself say so. */
  recordsFailure?: PaneFailure;
  /** The selected record's own read answered 5xx. */
  recordFailure?: PaneFailure;
}) {
  const base = `/${props.repo.full_name}`;
  const counts = tally(props.issues);
  const labels = tallyLabels(props.issues);
  const people = countBy(props.issues, (issue) => issue.user?.login);
  const selected = props.selected;
  const consoleHref = issueHref({
    base,
    state: props.state,
    label: props.label,
    assignee: props.assignee,
    number: selected?.number ?? props.issues[0]?.number ?? 0,
  });

  return (
    <ConsoleShell
      rail={
        <>
          <div class="rail-section">
            <p class="rail-title">Repository</p>
            <a class="rail-link" href={base} aria-current="page">
              <Icon name="repo" size={15} />
              {props.repo.name}
            </a>
            <a class="rail-link" href={`${base}/pulls?view=console`}>
              <Icon name="pull" size={15} />
              Pull requests
            </a>
          </div>

          <div class="rail-section">
            <p class="rail-title">State</p>
            <a
              class="rail-link"
              href={`${base}/issues?view=console`}
              aria-current={props.state === "open" ? "page" : undefined}
            >
              <Icon name="open" size={15} />
              Open
              {props.recordsFailure ? null : <span class="n">{counts.open}</span>}
            </a>
            <a
              class="rail-link"
              href={`${base}/issues?view=console&state=closed`}
              aria-current={props.state === "closed" ? "page" : undefined}
            >
              <Icon name="shut" size={15} />
              Closed
              {props.recordsFailure ? null : <span class="n">{counts.closed}</span>}
            </a>
          </div>

          {props.recordsFailure ? (
            // The counts, labels and reporters all come from the same read as the list.
            // Without it the pane would print zeroes it cannot stand behind, so it names
            // the fact; the repository and state links above still navigate.
            <PaneState
              what="The filters could not be counted."
              failure={props.recordsFailure}
              retry={props.href}
            />
          ) : (
            <>
              {labels.length > 0 ? (
                <div class="rail-section">
                  <p class="rail-title">Labels</p>
                  {labels.map(([name, entry]) => (
                    <a
                      class="rail-link"
                      href={`${base}/issues?view=console&labels=${encodeURIComponent(name)}`}
                      aria-current={props.label === name ? "page" : undefined}
                    >
                      <span
                        class="dot"
                        style={entry.color ? `background:#${entry.color}` : undefined}
                        aria-hidden="true"
                      />
                      {name}
                      <span class="n">{entry.count}</span>
                    </a>
                  ))}
                </div>
              ) : null}

              {people.length > 0 ? (
                <div class="rail-section">
                  <p class="rail-title">Reporter</p>
                  {people.map(([login, count]) => (
                    <a class="rail-link" href={`/users/${login}`}>
                      <Avatar login={login} size={20} />
                      {login}
                      <span class="n">{count}</span>
                    </a>
                  ))}
                </div>
              ) : null}
            </>
          )}
        </>
      }
      bar={
        <>
          <h1>Issues</h1>
          <span class="muted">{props.repo.full_name}</span>
          <div class="cluster">
            <ViewSwitch
              view="console"
              page={`${base}/issues${props.state === "closed" ? "?state=closed" : ""}`}
              console={consoleHref}
            />
            {props.canWrite ? (
              <a class="btn btn--sm btn--primary" href={`${base}/issues/new`}>
                New issue
              </a>
            ) : null}
          </div>
        </>
      }
      tabs={
        <>
          <a
            class="console-tab"
            href={`${base}/issues?view=console`}
            aria-current={props.state === "open" ? "page" : undefined}
          >
            <Icon name="open" size={14} />
            Open{props.recordsFailure ? null : ` ${counts.open}`}
          </a>
          <a
            class="console-tab"
            href={`${base}/issues?view=console&state=closed`}
            aria-current={props.state === "closed" ? "page" : undefined}
          >
            <Icon name="shut" size={14} />
            Closed{props.recordsFailure ? null : ` ${counts.closed}`}
          </a>
        </>
      }
      list={
        props.recordsFailure ? (
          <PaneState
            what="The records could not be read."
            failure={props.recordsFailure}
            retry={props.href}
          />
        ) : props.issues.length === 0 ? (
          <Empty>No issues match this view.</Empty>
        ) : (
          props.issues.map((issue) => {
            const active = selected?.number === issue.number;
            const glyph = stateGlyph(issue.state);
            return (
              <a
                class="crow"
                href={issueHref({
                  base,
                  state: props.state,
                  label: props.label,
                  assignee: props.assignee,
                  number: issue.number,
                })}
                aria-current={active ? "true" : undefined}
              >
                <span class={glyph.class} aria-label={glyph.label}>
                  <Icon name={glyph.name} size={18} />
                </span>
                <span class="num">#{issue.number}</span>
                <span class="crow-title">{issue.title}</span>
                <span class="crow-meta">
                  {issue.labels.slice(0, 2).map((label) => (
                    <span class="lbl" style={labelStyle(label.color)}>
                      {label.name}
                    </span>
                  ))}
                </span>
                <span class="crow-meta">
                  <Icon name="comment" size={14} />
                  {issue.comments}
                  {" · "}
                  {issue.user?.login ?? "unknown"}
                  {" · "}
                  <RelativeTime value={issue.updated_at} />
                </span>
              </a>
            );
          })
        )
      }
      side={
        props.recordFailure ? (
          <PaneState
            what="The record could not be read."
            failure={props.recordFailure}
            retry={props.href}
          />
        ) : selected ? (
          <>
            <section class="con__sect">
              <h2 class="con__sect-head">
                #{selected.number}
                <span class="cluster">
                  <span class={statePill(selected.state)}>{stateWord(selected.state)}</span>
                </span>
              </h2>
              <div class="con__sect-body">
                <p class="side-title">{selected.title}</p>
                <p class="side-meta">
                  <Avatar login={selected.user?.login ?? "unknown"} size={24} />
                  <span>
                    {selected.user?.login ?? "unknown"}
                    {" · "}
                    <RelativeTime value={selected.updated_at} />
                    {" · "}
                    {selected.comments} comments
                  </span>
                </p>
                <div class="cluster">
                  {selected.labels.map((label) => (
                    <span class="lbl" style={labelStyle(label.color)}>
                      {label.name}
                    </span>
                  ))}
                </div>
              </div>
            </section>

            <section class="con__sect">
              <h2 class="con__sect-head">Body</h2>
              <div class="con__sect-body prose">
                {selected.body ? (
                  <Markdown source={selected.body} />
                ) : (
                  <p class="muted">No description.</p>
                )}
              </div>
            </section>

            <section class="con__sect">
              <h2 class="con__sect-head">Actions</h2>
              <div class="con__sect-body">
                <div class="cluster">
                  <a class="btn btn--sm" href={`${base}/issues/${selected.number}`}>
                    Open thread
                  </a>
                  <a class="btn btn--sm" href={`${base}/issues/${selected.number}#comment`}>
                    Comment
                  </a>
                </div>
              </div>
            </section>

            <section class="con__sect">
              <h2 class="con__sect-head">Details</h2>
              <div class="con__sect-body">
                <p class="side-meta">
                  <strong>Assignee</strong>{" "}
                  {(selected.assignees ?? []).length > 0
                    ? selected.assignees!.map((assignee) => assignee.login).join(", ")
                    : "unassigned"}
                </p>
                <p class="side-meta">
                  <strong>Milestone</strong> {selected.milestone?.title ?? "none"}
                </p>
              </div>
            </section>
          </>
        ) : (
          // An unselected record pane used to be empty, which read the same as a failure.
          <PaneState what="No record is selected." hint="Pick a row to read it here." />
        )
      }
      foot={
        <>
          <span>
            <b>{selected ? `#${selected.number}` : "none"}</b> selected
            {props.recordsFailure ? null : ` of ${props.issues.length}`}
          </span>
          <span class="sep">|</span>
          {props.recordsFailure ? (
            // Zero would be a claim about the world; the count was never read.
            <span>the counts could not be read</span>
          ) : (
            <span>
              {counts.open} open · {counts.closed} closed
            </span>
          )}
          <span class="sep">|</span>
          <span>
            {props.repo.full_name}
            {props.label ? ` · label: ${props.label}` : ""}
            {props.assignee ? ` · assignee: ${props.assignee}` : ""}
          </span>
          {props.recordsFailure ? null : (
            <div class="cluster">
              <span>click a row to preview</span>
            </div>
          )}
        </>
      }
    />
  );
}

export interface PullRow {
  number: number;
  title: string;
  state: string;
  draft?: boolean;
  user?: { login: string } | null;
  head: { ref: string; sha?: string };
  base: { ref: string; sha?: string };
  updated_at: string;
  additions?: number;
  deletions?: number;
  changed_files?: number;
  body?: string;
}

function pullHref(state: string, number: number) {
  const params = new URLSearchParams({ view: "console", selected: String(number) });
  if (state !== "open") params.set("state", state);
  return `?${params.toString()}`;
}

export function PullConsolePage(props: {
  repo: RepoSummary & { full_name: string; default_branch: string };
  pulls: PullRow[];
  state: string;
  selected: PullRow | null;
  /** This page's own address, so a failed pane retries exactly the read that failed. */
  href: string;
  /** The list read answered 5xx; the rail's tallies and the list itself say so. */
  recordsFailure?: PaneFailure;
  /** The selected pull's own read answered 5xx. */
  recordFailure?: PaneFailure;
  /** The pull was read but its changed-file totals were not; the numbers are unknown. */
  filesFailure?: PaneFailure;
}) {
  const base = `/${props.repo.full_name}`;
  const counts = tally(props.pulls);
  const authors = countBy(props.pulls, (pull) => pull.user?.login);
  const selected = props.selected;

  return (
    <ConsoleShell
      wide
      rail={
        <>
          <div class="rail-section">
            <p class="rail-title">Repository</p>
            <a class="rail-link" href={base}>
              <Icon name="repo" size={15} />
              {props.repo.name}
            </a>
            <a class="rail-link" href={`${base}/issues?view=console`}>
              <Icon name="issue" size={15} />
              Issues
            </a>
          </div>
          <div class="rail-section">
            <p class="rail-title">State</p>
            <a
              class="rail-link"
              href={`${base}/pulls?view=console`}
              aria-current={props.state === "open" ? "page" : undefined}
            >
              <Icon name="open" size={15} />
              Open
              {props.recordsFailure ? null : <span class="n">{counts.open}</span>}
            </a>
            <a
              class="rail-link"
              href={`${base}/pulls?view=console&state=closed`}
              aria-current={props.state === "closed" ? "page" : undefined}
            >
              <Icon name="shut" size={15} />
              Closed
              {props.recordsFailure ? null : <span class="n">{counts.closed}</span>}
            </a>
          </div>
          {props.recordsFailure ? (
            // The state counts and the author tallies come from the list read. Without it
            // the pane names the fact; the filter links above still navigate.
            <PaneState
              what="The filters could not be counted."
              failure={props.recordsFailure}
              retry={props.href}
            />
          ) : authors.length > 0 ? (
            <div class="rail-section">
              <p class="rail-title">Author</p>
              {authors.map(([login, count]) => (
                <a class="rail-link" href={`/users/${login}`}>
                  <Avatar login={login} size={20} />
                  {login}
                  <span class="n">{count}</span>
                </a>
              ))}
            </div>
          ) : null}
        </>
      }
      bar={
        <>
          <h1>Pull requests</h1>
          <span class="muted">{props.repo.full_name}</span>
          <div class="cluster">
            <ViewSwitch
              view="console"
              page={`${base}/pulls${props.state === "closed" ? "?state=closed" : ""}`}
              console={`${base}/pulls${selected ? pullHref(props.state, selected.number) : "?view=console"}`}
            />
          </div>
        </>
      }
      tabs={
        <>
          <a
            class="console-tab"
            href={`${base}/pulls?view=console`}
            aria-current={props.state === "open" ? "page" : undefined}
          >
            <Icon name="open" size={14} />
            Open{props.recordsFailure ? null : ` ${counts.open}`}
          </a>
          <a
            class="console-tab"
            href={`${base}/pulls?view=console&state=closed`}
            aria-current={props.state === "closed" ? "page" : undefined}
          >
            <Icon name="shut" size={14} />
            Closed{props.recordsFailure ? null : ` ${counts.closed}`}
          </a>
        </>
      }
      list={
        props.recordsFailure ? (
          <PaneState
            what="The records could not be read."
            failure={props.recordsFailure}
            retry={props.href}
          />
        ) : props.pulls.length === 0 ? (
          <Empty>No pull requests match this view.</Empty>
        ) : (
          props.pulls.map((pull) => {
            const active = selected?.number === pull.number;
            const glyph = stateGlyph(pull.state);
            return (
              <a
                class="crow"
                href={`${base}/pulls${pullHref(props.state, pull.number)}`}
                aria-current={active ? "true" : undefined}
              >
                <span class={glyph.class} aria-label={pull.draft ? "Draft" : glyph.label}>
                  <Icon name={glyph.name} size={18} />
                </span>
                <span class="num">#{pull.number}</span>
                <span class="crow-title">{pull.title}</span>
                <span class="crow-meta">
                  {pull.draft ? <span class="pill pill--draft">Draft</span> : null}
                </span>
                <span class="crow-meta">
                  {pull.user?.login ?? "unknown"}
                  {" · "}
                  <RelativeTime value={pull.updated_at} />
                </span>
              </a>
            );
          })
        )
      }
      side={
        props.recordFailure ? (
          <PaneState
            what="The record could not be read."
            failure={props.recordFailure}
            retry={props.href}
          />
        ) : selected ? (
          <>
            <section class="con__sect">
              <h2 class="con__sect-head">
                #{selected.number}
                <span class="cluster">
                  <span class={statePill(selected.state, selected.draft)}>
                    {stateWord(selected.state, selected.draft)}
                  </span>
                </span>
              </h2>
              <div class="con__sect-body">
                <p class="side-title">{selected.title}</p>
                <p class="side-meta">
                  <Avatar login={selected.user?.login ?? "unknown"} size={24} />
                  <span>
                    {selected.user?.login ?? "unknown"}
                    {" wants to merge "}
                    <code>{selected.head.ref}</code> into <code>{selected.base.ref}</code>
                  </span>
                </p>
                {props.filesFailure ? (
                  // The pull was read; only its diff totals were not. Saying so beats
                  // printing `0 files`, which is a fact about the code nobody checked.
                  <p class="side-meta muted">
                    The changed-file counts could not be read.
                  </p>
                ) : (
                  <p class="side-meta">
                    <strong>{selected.changed_files ?? 0}</strong> files ·{" "}
                    <strong style="color: var(--open)">+{selected.additions ?? 0}</strong>{" "}
                    <strong style="color: var(--fail)">−{selected.deletions ?? 0}</strong>
                  </p>
                )}
              </div>
            </section>

            <section class="con__sect">
              <h2 class="con__sect-head">Body</h2>
              <div class="con__sect-body prose">
                {selected.body ? (
                  <Markdown source={selected.body} />
                ) : (
                  <p class="muted">No description.</p>
                )}
              </div>
            </section>

            <section class="con__sect">
              <h2 class="con__sect-head">Actions</h2>
              <div class="con__sect-body">
                <div class="cluster">
                  <a class="btn btn--sm" href={`${base}/pull/${selected.number}`}>
                    Open thread
                  </a>
                  <a class="btn btn--sm" href={`${base}/pull/${selected.number}/files`}>
                    Files changed
                  </a>
                </div>
              </div>
            </section>
          </>
        ) : (
          <PaneState what="No record is selected." hint="Pick a row to read it here." />
        )
      }
      foot={
        <>
          <span>
            <b>{selected ? `#${selected.number}` : "none"}</b> selected
            {props.recordsFailure ? null : ` of ${props.pulls.length}`}
          </span>
          <span class="sep">|</span>
          {props.recordsFailure ? (
            // Zero would be a claim about the world; the count was never read.
            <span>the counts could not be read</span>
          ) : (
            <span>
              {counts.open} open · {counts.closed} closed
            </span>
          )}
          <span class="sep">|</span>
          <span>{props.repo.full_name}</span>
          {props.recordsFailure ? null : (
            <div class="cluster">
              <span>click a row to preview</span>
            </div>
          )}
        </>
      }
    />
  );
}

export interface BlameRange {
  start_line: number;
  end_line: number;
  commit: {
    sha?: string;
    /** The blame endpoint flattens the commit: message and author sit at this level. */
    message?: string;
    author?: { login?: string; name?: string; date?: string } | null;
    commit?: { message?: string; author?: { name?: string; date?: string } };
  };
}

/**
 * The same contract on a file. The rail is the tree of the ref, the middle is the file,
 * the right is who last touched the visible lines. This is the test that the console is a
 * view rather than a list layout: the middle pane is code, and nothing else about the
 * frame changes.
 */
export function BlobConsolePage(props: {
  repo: RepoSummary & { full_name: string; default_branch: string };
  ref: string;
  path: string;
  text: string;
  entries: Array<{ name: string; path: string; type: "file" | "dir" }>;
  blame: BlameRange[];
  /** This page's own address, so a failed pane retries exactly the read that failed. */
  href: string;
  /** The tree read answered 5xx; the rail says so instead of showing an empty tree. */
  treeFailure?: PaneFailure;
  /** The blame read answered 5xx; the record pane says so instead of "no blame". */
  blameFailure?: PaneFailure;
}) {
  const base = `/${props.repo.full_name}`;
  const lines = props.text.split("\n");
  // Distinct commits, newest first, capped: the pane is a summary, not a history page.
  const commits: Array<{ sha: string; message: string; who: string; date?: string }> = [];
  const seen = new Set<string>();
  for (const range of props.blame) {
    const sha = range.commit?.sha ?? "";
    if (!sha || seen.has(sha)) continue;
    seen.add(sha);
    commits.push({
      sha,
      message:
        (range.commit?.message ?? range.commit?.commit?.message ?? "—").split("\n")[0] ?? "—",
      who:
        range.commit?.author?.login ??
        range.commit?.author?.name ??
        range.commit?.commit?.author?.name ??
        "unknown",
      date: range.commit?.author?.date ?? range.commit?.commit?.author?.date,
    });
    if (commits.length === 6) break;
  }

  return (
    <ConsoleShell
      rail={
        <>
          <div class="rail-section">
            <p class="rail-title">Repository</p>
            <a class="rail-link" href={base}>
              <Icon name="repo" size={15} />
              {props.repo.name}
            </a>
            <a class="rail-link" href={`${base}/issues?view=console`}>
              <Icon name="issue" size={15} />
              Issues
            </a>
            <a class="rail-link" href={`${base}/pulls?view=console`}>
              <Icon name="pull" size={15} />
              Pull requests
            </a>
          </div>
          <div class="rail-section">
            <p class="rail-title">
              Tree
              <span class="cluster">
                <span class="mono">{props.ref}</span>
              </span>
            </p>
            {props.treeFailure ? (
              <PaneState
                what="The tree could not be read."
                failure={props.treeFailure}
                retry={props.href}
              />
            ) : (
              props.entries.map((entry) => {
                const active = entry.path === props.path;
                return (
                  <a
                    class="rail-link"
                    href={`${base}/blob/${props.ref}/${entry.path}?view=console`}
                    aria-current={active ? "page" : undefined}
                  >
                    <Icon name={entry.type === "dir" ? "folder" : "file"} size={15} />
                    {entry.name}
                  </a>
                );
              })
            )}
          </div>
        </>
      }
      bar={
        <>
          <h1 class="mono" style="font-size: 14.5px; font-weight: 600">
            {props.path}
          </h1>
          <span class="muted">on {props.ref}</span>
          <div class="cluster">
            <ViewSwitch
              view="console"
              page={`${base}/blob/${props.ref}/${props.path}`}
              console={`${base}/blob/${props.ref}/${props.path}?view=console`}
            />
            <a class="btn btn--sm" href={`${base}/raw/${props.ref}/${props.path}`}>
              Raw
            </a>
          </div>
        </>
      }
      tabs={
        <>
          <a
            class="console-tab"
            href={`${base}/blob/${props.ref}/${props.path}?view=console`}
            aria-current="page"
          >
            <Icon name="file" size={14} />
            Code
          </a>
          <a class="console-tab" href={`${base}/blame/${props.ref}/${props.path}`}>
            <Icon name="history" size={14} />
            Blame
          </a>
          <a class="console-tab" href={`${base}/commits/${props.ref}`}>
            <Icon name="clock" size={14} />
            History
          </a>
        </>
      }
      listClass="code"
      list={
        <>
          {lines.map((line, index) => (
            <div class="code__line">
              <span>{index + 1}</span>
              <code>{line === "" ? " " : line}</code>
            </div>
          ))}
        </>
      }
      side={
        <>
          <section class="con__sect">
            <h2 class="con__sect-head">File</h2>
            <div class="con__sect-body">
              <p class="side-meta">
                <strong>{lines.length}</strong> lines · {props.text.length} bytes
              </p>
              <p class="side-meta">
                <strong>Ref</strong> <code>{props.ref}</code>
              </p>
              <p class="side-meta">
                <strong>Path</strong> <span class="mono">{props.path}</span>
              </p>
            </div>
          </section>
          <section class="con__sect">
            <h2 class="con__sect-head">
              Last touched
              <span class="cluster">
                <span class="pill pill--plain">{commits.length}</span>
              </span>
            </h2>
            <div class="con__sect-body">
              {props.blameFailure ? (
                // "No blame available" and "the blame could not be read" are different
                // sentences, and only one of them is true here.
                <PaneState
                  what="The blame could not be read."
                  failure={props.blameFailure}
                  retry={props.href}
                />
              ) : commits.length === 0 ? (
                <p class="muted small">No blame available for this path.</p>
              ) : (
                commits.map((commit) => (
                  <p class="side-meta">
                    <code>{commit.sha.slice(0, 7)}</code>
                    <span>{commit.message}</span>
                  </p>
                ))
              )}
            </div>
          </section>
          <section class="con__sect">
            <h2 class="con__sect-head">Actions</h2>
            <div class="con__sect-body">
              <div class="cluster">
                <a class="btn btn--sm" href={`${base}/blame/${props.ref}/${props.path}`}>
                  Blame
                </a>
                <a class="btn btn--sm" href={`${base}/raw/${props.ref}/${props.path}`}>
                  Raw
                </a>
              </div>
            </div>
          </section>
        </>
      }
      foot={
        <>
          <span class="mono">{props.path}</span>
          <span class="sep">|</span>
          <span>
            {lines.length} lines · {props.ref}
          </span>
          <div class="cluster">
            <span>read-only console</span>
          </div>
        </>
      }
    />
  );
}
