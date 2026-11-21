import type { Child } from "hono/jsx";

import { Icon } from "./icons";
import { Avatar, Markdown, RelativeTime, type IssueSummary, type RepoSummary } from "./pages";

/**
 * The console view (D51).
 *
 * Not a page with a wide table: three panes on one screen, the record you picked in the
 * middle and the record itself on the right. Selection is a query parameter, so the view
 * works with scripting off, a link is shareable, and the list never disappears while you
 * read. Nothing here is specific to issues or pulls — the shell takes three panes and a
 * status line, and each page fills them with its own thing.
 */

export interface ConsoleShellProps {
  rail: Child;
  bar: Child;
  tabs?: Child;
  list: Child;
  side: Child;
  foot: Child;
}

export function ConsoleShell(props: ConsoleShellProps) {
  return (
    <div class="console">
      <aside class="console-rail">{props.rail}</aside>
      <section class="console-main">
        <div class="console-bar">{props.bar}</div>
        {props.tabs ? <div class="console-tabs">{props.tabs}</div> : null}
        <div class="console-list">{props.list}</div>
      </section>
      <aside class="console-side">{props.side}</aside>
      <footer class="console-foot">{props.foot}</footer>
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
}) {
  const base = `/${props.repo.full_name}`;
  const counts = tally(props.issues);
  const labels = countBy(props.issues, (issue) => issue.labels[0]?.name);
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
              <Icon name="repo" size={14} />
              {props.repo.name}
            </a>
            <a class="rail-link" href={`${base}/pulls?view=console`}>
              <Icon name="pull" size={14} />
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
              <Icon name="issue" size={14} />
              Open
              <span class="count">{counts.open}</span>
            </a>
            <a
              class="rail-link"
              href={`${base}/issues?view=console&state=closed`}
              aria-current={props.state === "closed" ? "page" : undefined}
            >
              <Icon name="check" size={14} />
              Closed
              <span class="count">{counts.closed}</span>
            </a>
          </div>

          {labels.length > 0 ? (
            <div class="rail-section">
              <p class="rail-title">Labels</p>
              {labels.map(([name, count]) => (
                <a
                  class="rail-link"
                  href={`${base}/issues?view=console&labels=${encodeURIComponent(name)}`}
                  aria-current={props.label === name ? "page" : undefined}
                >
                  <span class="label-chip" style={`--label:#888888`}>
                    {name}
                  </span>
                  <span class="count">{count}</span>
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
                  <span class="count">{count}</span>
                </a>
              ))}
            </div>
          ) : null}
        </>
      }
      bar={
        <>
          <h1>Issues</h1>
          <span class="muted">{props.repo.full_name}</span>
          <div class="console-actions">
            <ViewSwitch
              view="console"
              page={`${base}/issues${props.state === "closed" ? "?state=closed" : ""}`}
              console={consoleHref}
            />
            {props.canWrite ? (
              <a class="button primary" href={`${base}/issues/new`}>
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
            <Icon name="issue" size={14} />
            Open <span class="count">{counts.open}</span>
          </a>
          <a
            class="console-tab"
            href={`${base}/issues?view=console&state=closed`}
            aria-current={props.state === "closed" ? "page" : undefined}
          >
            <Icon name="check" size={14} />
            Closed <span class="count">{counts.closed}</span>
          </a>
        </>
      }
      list={
        props.issues.length === 0 ? (
          <p class="muted" style="padding: var(--space-4)">
            No issues match this view.
          </p>
        ) : (
          props.issues.map((issue) => {
            const active = selected?.number === issue.number;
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
                <span class={`issue-state ${issue.state}`} aria-hidden="true">
                  {issue.state === "open" ? "◉" : "✓"}
                </span>
                <span class="num">#{issue.number}</span>
                <span class="crow-title">{issue.title}</span>
                <span class="crow-labels">
                  {issue.labels.slice(0, 2).map((label) => (
                    <span class="label-chip" style={`--label:#${label.color}`}>
                      {label.name}
                    </span>
                  ))}
                </span>
                <span class="crow-meta">
                  <Icon name="comment" size={12} />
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
        selected ? (
          <>
            <section class="side-section">
              <h2 class="side-head">
                #{selected.number}
                <span class="count">
                  <span class={`state-pill ${selected.state}`}>{selected.state}</span>
                </span>
              </h2>
              <div class="side-body">
                <p class="side-title">{selected.title}</p>
                <p class="side-meta">
                  <Avatar login={selected.user?.login ?? "unknown"} size={20} />
                  {selected.user?.login ?? "unknown"}
                  {" · "}
                  <RelativeTime value={selected.updated_at} />
                  {" · "}
                  {selected.comments} comments
                </p>
                <div class="crow-labels">
                  {selected.labels.map((label) => (
                    <span class="label-chip" style={`--label:#${label.color}`}>
                      {label.name}
                    </span>
                  ))}
                </div>
              </div>
            </section>

            <section class="side-section">
              <h2 class="side-head">Body</h2>
              <div class="side-body prose">
                {selected.body ? (
                  <Markdown source={selected.body} />
                ) : (
                  <p class="muted">No description.</p>
                )}
              </div>
            </section>

            <section class="side-section">
              <h2 class="side-head">Actions</h2>
              <div class="side-body">
                <div class="side-actions">
                  <a class="button" href={`${base}/issues/${selected.number}`}>
                    Open thread
                  </a>
                  <a class="button" href={`${base}/issues/${selected.number}#comment`}>
                    Comment
                  </a>
                </div>
              </div>
            </section>

            <section class="side-section">
              <h2 class="side-head">Details</h2>
              <div class="side-body">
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
        ) : null
      }
      foot={
        <>
          <span>
            {selected ? `#${selected.number}` : "none"} selected of {props.issues.length}
          </span>
          <span class="sep">|</span>
          <span>
            {counts.open} open · {counts.closed} closed
          </span>
          <span class="sep">|</span>
          <span>
            {props.repo.full_name}
            {props.label ? ` · label: ${props.label}` : ""}
            {props.assignee ? ` · assignee: ${props.assignee}` : ""}
          </span>
          <span class="spacer" />
          <span>click a row to preview</span>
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
}) {
  const base = `/${props.repo.full_name}`;
  const counts = tally(props.pulls);
  const authors = countBy(props.pulls, (pull) => pull.user?.login);
  const selected = props.selected;

  return (
    <ConsoleShell
      rail={
        <>
          <div class="rail-section">
            <p class="rail-title">Repository</p>
            <a class="rail-link" href={base}>
              <Icon name="repo" size={14} />
              {props.repo.name}
            </a>
            <a class="rail-link" href={`${base}/issues?view=console`}>
              <Icon name="issue" size={14} />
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
              <Icon name="pull" size={14} />
              Open
              <span class="count">{counts.open}</span>
            </a>
            <a
              class="rail-link"
              href={`${base}/pulls?view=console&state=closed`}
              aria-current={props.state === "closed" ? "page" : undefined}
            >
              <Icon name="check" size={14} />
              Closed
              <span class="count">{counts.closed}</span>
            </a>
          </div>
          {authors.length > 0 ? (
            <div class="rail-section">
              <p class="rail-title">Author</p>
              {authors.map(([login, count]) => (
                <a class="rail-link" href={`/users/${login}`}>
                  <Avatar login={login} size={20} />
                  {login}
                  <span class="count">{count}</span>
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
          <div class="console-actions">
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
            <Icon name="pull" size={14} />
            Open <span class="count">{counts.open}</span>
          </a>
          <a
            class="console-tab"
            href={`${base}/pulls?view=console&state=closed`}
            aria-current={props.state === "closed" ? "page" : undefined}
          >
            <Icon name="check" size={14} />
            Closed <span class="count">{counts.closed}</span>
          </a>
        </>
      }
      list={
        props.pulls.length === 0 ? (
          <p class="muted" style="padding: var(--space-4)">
            No pull requests match this view.
          </p>
        ) : (
          props.pulls.map((pull) => {
            const active = selected?.number === pull.number;
            return (
              <a
                class="crow"
                href={`${base}/pulls${pullHref(props.state, pull.number)}`}
                aria-current={active ? "true" : undefined}
              >
                <span class={`issue-state ${pull.state}`} aria-hidden="true">
                  {pull.state === "open" ? (pull.draft ? "◌" : "◉") : "✓"}
                </span>
                <span class="num">#{pull.number}</span>
                <span class="crow-title">{pull.title}</span>
                <span class="crow-labels">
                  {pull.draft ? <span class="pill draft">Draft</span> : null}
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
        selected ? (
          <>
            <section class="side-section">
              <h2 class="side-head">
                #{selected.number}
                <span class="count">
                  <span class={`state-pill ${selected.state}`}>
                    {selected.draft ? "draft" : selected.state}
                  </span>
                </span>
              </h2>
              <div class="side-body">
                <p class="side-title">{selected.title}</p>
                <p class="side-meta">
                  <Avatar login={selected.user?.login ?? "unknown"} size={20} />
                  {selected.user?.login ?? "unknown"}
                  {" wants to merge "}
                  <code>{selected.head.ref}</code> into <code>{selected.base.ref}</code>
                </p>
                <p class="side-meta">
                  <strong>{selected.changed_files ?? 0}</strong> files ·{" "}
                  <strong class="add">+{selected.additions ?? 0}</strong>{" "}
                  <strong class="del">−{selected.deletions ?? 0}</strong>
                </p>
              </div>
            </section>

            <section class="side-section">
              <h2 class="side-head">Body</h2>
              <div class="side-body prose">
                {selected.body ? (
                  <Markdown source={selected.body} />
                ) : (
                  <p class="muted">No description.</p>
                )}
              </div>
            </section>

            <section class="side-section">
              <h2 class="side-head">Actions</h2>
              <div class="side-body">
                <div class="side-actions">
                  <a class="button" href={`${base}/pull/${selected.number}`}>
                    Open thread
                  </a>
                  <a class="button" href={`${base}/pull/${selected.number}/files`}>
                    Files changed
                  </a>
                </div>
              </div>
            </section>
          </>
        ) : null
      }
      foot={
        <>
          <span>
            {selected ? `#${selected.number}` : "none"} selected of {props.pulls.length}
          </span>
          <span class="sep">|</span>
          <span>
            {counts.open} open · {counts.closed} closed
          </span>
          <span class="sep">|</span>
          <span>{props.repo.full_name}</span>
          <span class="spacer" />
          <span>click a row to preview</span>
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
              <Icon name="repo" size={14} />
              {props.repo.name}
            </a>
            <a class="rail-link" href={`${base}/issues?view=console`}>
              <Icon name="issue" size={14} />
              Issues
            </a>
            <a class="rail-link" href={`${base}/pulls?view=console`}>
              <Icon name="pull" size={14} />
              Pull requests
            </a>
          </div>
          <div class="rail-section">
            <p class="rail-title">
              Tree <span class="count mono">{props.ref}</span>
            </p>
            {props.entries.map((entry) => {
              const active = entry.path === props.path;
              return (
                <a
                  class="rail-link"
                  href={`${base}/blob/${props.ref}/${entry.path}?view=console`}
                  aria-current={active ? "page" : undefined}
                >
                  <Icon name={entry.type === "dir" ? "folder" : "file"} size={14} />
                  {entry.name}
                </a>
              );
            })}
          </div>
        </>
      }
      bar={
        <>
          <h1 class="mono" style="font-size: var(--fs-small); font-weight: 600">
            {props.path}
          </h1>
          <span class="muted">on {props.ref}</span>
          <div class="console-actions">
            <ViewSwitch
              view="console"
              page={`${base}/blob/${props.ref}/${props.path}`}
              console={`${base}/blob/${props.ref}/${props.path}?view=console`}
            />
            <a class="button" href={`${base}/raw/${props.ref}/${props.path}`}>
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
            <Icon name="issue" size={14} />
            Blame
          </a>
          <a class="console-tab" href={`${base}/commits/${props.ref}`}>
            <Icon name="check" size={14} />
            History
          </a>
        </>
      }
      list={
        <div class="code-view console-code">
          <table role="presentation">
            <tbody>
              {lines.map((line, index) => (
                <tr>
                  <td class="line-number">{index + 1}</td>
                  <td class="line-code">
                    <code>{line === "" ? " " : line}</code>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      }
      side={
        <>
          <section class="side-section">
            <h2 class="side-head">File</h2>
            <div class="side-body">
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
          <section class="side-section">
            <h2 class="side-head">
              Last touched <span class="count">{commits.length}</span>
            </h2>
            <div class="side-body">
              {commits.length === 0 ? (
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
          <section class="side-section">
            <h2 class="side-head">Actions</h2>
            <div class="side-body">
              <div class="side-actions">
                <a class="button" href={`${base}/blame/${props.ref}/${props.path}`}>
                  Blame
                </a>
                <a class="button" href={`${base}/raw/${props.ref}/${props.path}`}>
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
          <span class="spacer" />
          <span>read-only console</span>
        </>
      }
    />
  );
}
