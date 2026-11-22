import type { Child } from "hono/jsx";

import { FileIcon, FolderIcon } from "./file-icon";
import { highlightLines, languageFor } from "../lib/highlight";
import { Icon, type IconName } from "./icons";
import {
  Avatar,
  DiffView,
  Empty,
  Markdown,
  RelativeTime,
  labelStyle,
  type IssueSummary,
  type RepoSummary,
} from "./pages";
import { MarkdownEditor } from "./markdown-editor";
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

/** One row the palette can jump to, copied from the list the page already drew. */
export interface PaletteRecord {
  href: string;
  number: number;
  title: string;
  /** The word in the mock's right-hand hint: open, closed, merged or draft. */
  hint: string;
  glyph: { class: string; name: IconName; label: string };
}

export interface ConsoleShellProps {
  rail: Child;
  bar: Child;
  tabs?: Child;
  list: Child;
  /** The middle pane's own class: the code page adds `.code` so each child is a line. */
  listClass?: string;
  /** Pull requests want the wider rail and record pane the mock draws (`console--wide`). */
  wide?: boolean;
  /**
   * The record pane is the place the record is read: its conversation, its reply, its
   * facts. `console--thread` gives that pane the width the list does not need.
   */
  thread?: boolean;
  side: Child;
  foot: Child;
  /**
   * The page's own rows, offered to the palette as a group of their own. They are the
   * same rows the list draws, so the palette filters what is on screen and never reads
   * anything. The title is the page's own name: the mock says "Issues" on the issues
   * console, and the pulls console says "Pull requests" because that is what its rows are.
   */
  records?: { title: string; rows: PaletteRecord[] };
}

export function ConsoleShell(props: ConsoleShellProps) {
  const shell = props.thread
    ? "console console--thread"
    : props.wide
      ? "console console--wide"
      : "console";

  return (
    <div class={shell}>
      <aside class="console-rail" aria-label="Filters">
        {props.rail}
      </aside>
      {/* Without tabs the list is the grid's second child; naming that shape keeps the
          `1fr` row from being an empty third row the list never reaches. */}
      <section
        class={props.tabs ? "console-main" : "console-main console-main--no-tabs"}
        aria-label="Records"
      >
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
      {/* Hidden until the palette's script moves the group into the dialog. No rows, no
          group: the palette draws what this page holds, never an empty heading. */}
      {props.records && props.records.rows.length > 0 ? (
        <div hidden data-palette-records>
          <div class="palette__group">
            <p class="palette__group-title">{props.records.title}</p>
            {props.records.rows.map((row) => (
              <a
                class="palette__item"
                href={row.href}
                data-palette-item
                data-label={`#${row.number} ${row.title} ${row.hint}`}
              >
                <span class={row.glyph.class} aria-label={row.glyph.label}>
                  <Icon name={row.glyph.name} size={16} />
                </span>
                #{row.number} {row.title}
                <span class="hint">{row.hint}</span>
              </a>
            ))}
          </div>
        </div>
      ) : null}
      <script
        dangerouslySetInnerHTML={{
          // The file tree is as tall as the repository; the row the reader is on can be
          // far below the fold. Bring it into the rail's own scroll, not the page's.
          __html: `(function () {
  var rail = document.querySelector(".console-rail");
  if (!rail) return;
  var active = rail.querySelector('.rail-link[aria-current="page"]');
  if (!active) return;
  var box = rail.getBoundingClientRect();
  var row = active.getBoundingClientRect();
  if (row.top < box.top || row.bottom > box.bottom) {
    rail.scrollTop = active.offsetTop - rail.clientHeight / 2;
  }
})();`,
        }}
      />
    </div>
  );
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

/** A list row as the palette needs it: the record's own link, number, title and state. */
function paletteRecord(props: {
  href: string;
  number: number;
  title: string;
  state: string;
  draft?: boolean;
}): PaletteRecord {
  const glyph = stateGlyph(props.state);
  return {
    href: props.href,
    number: props.number,
    title: props.title,
    hint: props.draft ? "draft" : props.state,
    glyph: props.draft ? { ...glyph, label: "Draft" } : glyph,
  };
}

/**
 * One act in a record's conversation: who, when, and what they said.
 *
 * The body is the record's own words, so it is rendered as Markdown like everywhere else;
 * a review also names the file and line it was written on, which is the only difference
 * between a review comment and a comment.
 */
/** One comment as both consoles receive it: the API's issue-comment shape. */
export interface ThreadComment {
  id: number;
  body: string;
  created_at: string;
  user?: { login: string } | null;
}

export interface ThreadItem {
  login: string;
  /** ISO timestamp, or the sentence a first item uses instead ("opened 3 days ago"). */
  when: string;
  /** The word after the name: "opened", "commented", "approved", "requested changes". */
  verb?: string;
  body: string;
  path?: string;
  badge?: { class: string; word: string };
}

/**
 * The conversation, as the pane's spine: one speaker per row, a hairline between them.
 *
 * It is deliberately not the page's `.timeline`: that is a card inside a column with room
 * to breathe, and this pane is a reading surface for one record. Same content, tighter
 * rhythm, no heading per part — a "Body" heading above one paragraph cost three lines of
 * chrome and pushed the reply out of sight.
 */
export function RecordThread(props: { items: ThreadItem[]; empty?: string }) {
  if (props.items.length === 0) {
    return (
      <p class="muted" style="padding: var(--s3)">
        {props.empty ?? "Nothing said yet."}
      </p>
    );
  }
  return (
    <div class="con__thread">
      {props.items.map((item) => (
        <article class="con__comment">
          <Avatar login={item.login} size={26} />
          <div>
            <div class="con__comment-head">
              <b>{item.login}</b>
              {item.badge ? <span class={item.badge.class}>{item.badge.word}</span> : null}
              {item.path ? <code>{item.path}</code> : null}
              <span>
                {item.verb ? `${item.verb} ` : ""}
                <RelativeTime value={item.when} />
              </span>
            </div>
            <div class="con__comment-text prose">
              <Markdown source={item.body} />
            </div>
          </div>
        </article>
      ))}
    </div>
  );
}

/**
 * The reply, in the column of the comments it follows.
 *
 * `next` is the console's own address so the post comes back here and not to the record's
 * full page: replying must not throw the reader out of the console, which was the whole
 * reason the pane grew a reply.
 */
export function RecordReply(props: {
  action: string;
  next: string;
  id: string;
  placeholder: string;
  label: string;
  /** Pulls take a review, which has three endings; an issue has one. */
  review?: boolean;
  note?: string;
}) {
  return (
    <form class="con__reply" method="post" action={props.action}>
      <input type="hidden" name="next" value={props.next} />
      <MarkdownEditor
        id={props.id}
        name="body"
        label={props.label}
        rows={3}
        placeholder={props.placeholder}
      />
      <div class="form__actions">
        {props.review ? (
          <>
            <button class="btn btn--sm" name="event" value="COMMENT" type="submit">
              Comment
            </button>
            <button class="btn btn--primary btn--sm" name="event" value="APPROVE" type="submit">
              Approve
            </button>
            <button class="btn btn--sm" name="event" value="REQUEST_CHANGES" type="submit">
              Request changes
            </button>
          </>
        ) : (
          <button class="btn btn--primary btn--sm" type="submit">
            Comment
          </button>
        )}
      </div>
      {props.note ? <p class="con__reply-note">{props.note}</p> : null}
    </form>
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
  const params = new URLSearchParams({ selected: String(props.number) });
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
  selected: (IssueSummary & { body?: string; created_at?: string }) | null;
  counts: { open: number; closed: number };
  limit: number;
  moreHref?: string;
  canWrite?: boolean;
  /** Who is reading, so the pane can offer a reply to somebody and a sign-in to nobody. */
  viewer?: string | null;
  /** The selected record's conversation, in the order it happened. */
  comments?: ThreadComment[];
  /** The conversation read answered 5xx: the record is still readable, the thread is not. */
  commentsFailure?: PaneFailure;
  /** This page's own address, so a failed pane retries exactly the read that failed. */
  href: string;
  /** The list read answered 5xx; its row of the rail and the list itself say so. */
  recordsFailure?: PaneFailure;
  /** The selected record's own read answered 5xx. */
  recordFailure?: PaneFailure;
}) {
  const base = `/${props.repo.full_name}`;
  const counts = props.counts;
  const visible = props.issues.slice(0, props.limit);
  const labels = tallyLabels(props.issues);
  const people = countBy(props.issues, (issue) => issue.user?.login);
  const selected = props.selected;

  return (
    <ConsoleShell
      thread
      rail={
        <>
          <div class="rail-section">
            <p class="rail-title">State</p>
            <a
              class="rail-link"
              href={`${base}/issues`}
              aria-current={props.state === "open" ? "page" : undefined}
            >
              <Icon name="open" size={15} />
              Open
              {props.recordsFailure ? null : <span class="n">{counts.open}</span>}
            </a>
            <a
              class="rail-link"
              href={`${base}/issues?state=closed`}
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
                      href={`${base}/issues?labels=${encodeURIComponent(name)}`}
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
          <h1>
            Issues
            {props.recordsFailure ? null : (
              <span class="muted num">
                {props.state === "closed" ? counts.closed : counts.open}
              </span>
            )}
          </h1>
          <span class="muted">{props.repo.full_name}</span>
          <div class="cluster">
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
            href={`${base}/issues`}
            aria-current={props.state === "open" ? "page" : undefined}
          >
            <Icon name="open" size={14} />
            Open{props.recordsFailure ? null : ` ${counts.open}`}
          </a>
          <a
            class="console-tab"
            href={`${base}/issues?state=closed`}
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
          visible.map((issue) => {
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
                <span class="crow-labels">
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
            <div class="con__head">
              <div class="cluster" style="gap: var(--s2)">
                <span class="mono muted">#{selected.number}</span>
                <span class={statePill(selected.state)}>{stateWord(selected.state)}</span>
                <span class="muted" style="margin-left: auto; font-size: 12.5px">
                  {selected.comments} {selected.comments === 1 ? "comment" : "comments"}
                </span>
              </div>
              <p class="side-title">{selected.title}</p>
              {/* No byline here: the first act of the thread below is the same sentence,
                  and a pane that reads a line twice spends the room the reply needs. */}
              {selected.labels.length > 0 ? (
                <div class="cluster">
                  {selected.labels.map((label) => (
                    <span class="lbl" style={labelStyle(label.color)}>
                      {label.name}
                    </span>
                  ))}
                </div>
              ) : null}
            </div>

            {/* The body is the first act of the conversation, not a section above it:
                a record and its replies are one thread, which is how it reads. */}
            <RecordThread
              items={[
                {
                  login: selected.user?.login ?? "unknown",
                  when: selected.created_at ?? selected.updated_at,
                  verb: "opened",
                  body: selected.body?.trim() ? selected.body : "_No description provided._",
                },
                ...(props.comments ?? []).map((comment) => ({
                  login: comment.user?.login ?? "unknown",
                  when: comment.created_at,
                  body: comment.body,
                })),
              ]}
            />

            {props.commentsFailure ? (
              <p class="con__reply-note" style="padding: 0 var(--s3) var(--s3)">
                The comments could not be read: {props.commentsFailure.message}
              </p>
            ) : null}

            {props.viewer ? (
              <RecordReply
                action={`${base}/issues/${selected.number}/comments`}
                next={props.href}
                id={`issue-${selected.number}-comment`}
                label="Comment"
                placeholder="Leave a comment"
              />
            ) : (
              <p class="con__reply-note" style="padding: 0 var(--s3) var(--s3)">
                <a href="/login">Sign in</a> to comment.
              </p>
            )}

            <dl class="con__facts">
              <div class="con__fact">
                <dt>Assignee</dt>
                <dd>
                  {(selected.assignees ?? []).map((assignee) => assignee.login).join(", ") ||
                    "unassigned"}
                </dd>
              </div>
              <div class="con__fact">
                <dt>Milestone</dt>
                <dd>{selected.milestone?.title ?? "none"}</dd>
              </div>
            </dl>

            <div class="con__acts">
              {props.viewer ? (
                <form method="post" action={`${base}/issues/${selected.number}/state`}>
                  <input
                    type="hidden"
                    name="state"
                    value={selected.state === "open" ? "closed" : "open"}
                  />
                  {/* Back to this pane, not to the record's own page. */}
                  <input type="hidden" name="next" value={props.href} />
                  <button class="btn btn--sm" type="submit">
                    {selected.state === "open" ? "Close issue" : "Reopen issue"}
                  </button>
                </form>
              ) : null}
              {props.viewer ? (
                <a class="btn btn--sm btn--quiet" href={`${base}/issues/${selected.number}/edit`}>
                  Edit
                </a>
              ) : null}
              <a class="btn btn--sm btn--quiet" href={`${base}/issues/${selected.number}`}>
                Open full page
              </a>
            </div>
          </>
        ) : (
          // An unselected record pane used to be empty, which read the same as a failure.
          <PaneState what="No record is selected." hint="Pick a row to read it here." />
        )
      }
      records={
        props.recordsFailure || visible.length === 0
          ? undefined
          : {
              title: "Issues",
              rows: visible.map((issue) =>
                paletteRecord({
                  href: issueHref({
                    base,
                    state: props.state,
                    label: props.label,
                    assignee: props.assignee,
                    number: issue.number,
                  }),
                  number: issue.number,
                  title: issue.title,
                  state: issue.state,
                }),
              ),
            }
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
              Showing {visible.length} of {props.issues.length} {props.state} issues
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
              {props.moreHref ? (
                <a class="more" href={props.moreHref}>
                  Load more
                </a>
              ) : (
                <span>click a row to preview</span>
              )}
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
  created_at?: string;
  head: { ref: string; sha?: string };
  base: { ref: string; sha?: string };
  updated_at: string;
  additions?: number;
  deletions?: number;
  changed_files?: number;
  body?: string;
}

function pullHref(state: string, number: number) {
  const params = new URLSearchParams({ selected: String(number) });
  if (state !== "open") params.set("state", state);
  return `?${params.toString()}`;
}

export function PullConsolePage(props: {
  repo: RepoSummary & { full_name: string; default_branch: string };
  pulls: PullRow[];
  state: string;
  selected: PullRow | null;
  counts: { open: number; closed: number };
  limit: number;
  moreHref?: string;
  canWrite?: boolean;
  /** This page's own address, so a failed pane retries exactly the read that failed. */
  href: string;
  /** The list read answered 5xx; the rail's tallies and the list itself say so. */
  recordsFailure?: PaneFailure;
  /** The selected pull's own read answered 5xx. */
  recordFailure?: PaneFailure;
  /** The pull was read but its changed-file totals were not; the numbers are unknown. */
  filesFailure?: PaneFailure;
  /** Who is reading, so the pane can offer a review to somebody and a sign-in to nobody. */
  viewer?: string | null;
  /** The conversation: reviews with their verdict, and the comments left on lines. */
  thread?: ThreadItem[];
  /** The conversation read answered 5xx: the record is still readable, the thread is not. */
  threadFailure?: PaneFailure;
}) {
  const base = `/${props.repo.full_name}`;
  const counts = props.counts;
  const visible = props.pulls.slice(0, props.limit);
  const authors = countBy(props.pulls, (pull) => pull.user?.login);
  const selected = props.selected;

  return (
    <ConsoleShell
      thread
      rail={
        <>
          <div class="rail-section">
            <p class="rail-title">State</p>
            <a
              class="rail-link"
              href={`${base}/pulls`}
              aria-current={props.state === "open" ? "page" : undefined}
            >
              <Icon name="open" size={15} />
              Open
              {props.recordsFailure ? null : <span class="n">{counts.open}</span>}
            </a>
            <a
              class="rail-link"
              href={`${base}/pulls?state=closed`}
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
          <h1>
            Pull requests
            {props.recordsFailure ? null : (
              <span class="muted num">
                {props.state === "closed" ? counts.closed : counts.open}
              </span>
            )}
          </h1>
          <span class="muted">{props.repo.full_name}</span>
          <div class="cluster">
            {props.canWrite ? (
              <a class="btn btn--sm btn--primary" href={`${base}/pulls/new`}>
                New pull request
              </a>
            ) : null}
          </div>
        </>
      }
      tabs={
        <>
          <a
            class="console-tab"
            href={`${base}/pulls`}
            aria-current={props.state === "open" ? "page" : undefined}
          >
            <Icon name="open" size={14} />
            Open{props.recordsFailure ? null : ` ${counts.open}`}
          </a>
          <a
            class="console-tab"
            href={`${base}/pulls?state=closed`}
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
          visible.map((pull) => {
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
                {/* The draft marker rides in the byline: this list is drawn in the thread
                    layout, whose row has no separate slot for a tag. */}
                <span class="crow-meta">
                  {pull.draft ? <span class="pill pill--draft">Draft</span> : null}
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
            <div class="con__head">
              <div class="cluster" style="gap: var(--s2)">
                <span class="mono muted">#{selected.number}</span>
                <span class={statePill(selected.state, selected.draft)}>
                  {stateWord(selected.state, selected.draft)}
                </span>
                <span class="muted" style="margin-left: auto; font-size: 12.5px">
                  {props.filesFailure ? (
                    "size unknown"
                  ) : (
                    <>
                      {selected.changed_files ?? 0}
                      {selected.changed_files === 1 ? " file" : " files"} ·{" "}
                      <b style="color: var(--open)">+{selected.additions ?? 0}</b>{" "}
                      <b style="color: var(--fail)">−{selected.deletions ?? 0}</b>
                    </>
                  )}
                </span>
              </div>
              <p class="side-title">{selected.title}</p>
              <p class="side-meta">
                <Avatar login={selected.user?.login ?? "unknown"} size={20} />
                <span>
                  {selected.user?.login ?? "unknown"} wants to merge{" "}
                  <code>{selected.head.ref}</code> into <code>{selected.base.ref}</code>
                  {" · "}
                  <RelativeTime value={selected.created_at ?? selected.updated_at} />
                </span>
              </p>
            </div>

            <RecordThread
              items={[
                {
                  login: selected.user?.login ?? "unknown",
                  when: selected.created_at ?? selected.updated_at,
                  verb: "opened",
                  body: selected.body?.trim() ? selected.body : "_No description provided._",
                },
                ...(props.thread ?? []),
              ]}
            />

            {props.threadFailure ? (
              <p class="con__reply-note" style="padding: 0 var(--s3) var(--s3)">
                The conversation could not be read: {props.threadFailure.message}
              </p>
            ) : null}

            {props.viewer && selected.state === "open" ? (
              <RecordReply
                action={`${base}/pull/${selected.number}/reviews`}
                next={props.href}
                id={`pull-${selected.number}-review`}
                label="Review"
                placeholder="Explain your review"
                review
                note="A comment here is a review comment. Approving answers one open requirement (0030)."
              />
            ) : null}

            <div class="con__acts">
              <a class="btn btn--sm" href={`${base}/pull/${selected.number}/files`}>
                Files changed
              </a>
              <a class="btn btn--sm btn--quiet" href={`${base}/pull/${selected.number}`}>
                Open full page
              </a>
            </div>
          </>
        ) : (
          <PaneState what="No record is selected." hint="Pick a row to read it here." />
        )
      }
      records={
        props.recordsFailure || visible.length === 0
          ? undefined
          : {
              title: "Pull requests",
              rows: visible.map((pull) =>
                paletteRecord({
                  href: `${base}/pulls${pullHref(props.state, pull.number)}`,
                  number: pull.number,
                  title: pull.title,
                  state: pull.state,
                  draft: pull.draft,
                }),
              ),
            }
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
              Showing {visible.length} of {props.pulls.length} {props.state} pull requests
            </span>
          )}
          <span class="sep">|</span>
          <span>{props.repo.full_name}</span>
          {props.recordsFailure ? null : (
            <div class="cluster">
              {props.moreHref ? (
                <a class="more" href={props.moreHref}>
                  Load more
                </a>
              ) : (
                <span>click a row to preview</span>
              )}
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

/** Who blame attributes a range to: the login when it has one, the recorded name otherwise. */
function blameAuthor(range: BlameRange): string {
  return (
    range.commit?.author?.login ??
    range.commit?.author?.name ??
    range.commit?.commit?.author?.name ??
    "unknown"
  );
}

/** Ranges the record pane names before it hands the reader to the full blame page. */
const BLAME_RANGES_SHOWN = 6;

export interface TreeEntry {
  name: string;
  path: string;
  type: "file" | "dir";
}

/**
 * One directory's children. `path` is the directory they sit in; `""` is the root. The
 * console reads one level per directory between the root and what it is showing, so the
 * rail can draw a tree that is expanded exactly along the current path.
 */
export interface TreeLevel {
  path: string;
  entries: TreeEntry[];
  /**
   * The server stopped listing this tree: Enroute refuses to answer a tree that is too
   * large in full, and the remainder is not knowable from what it sent. A level without
   * this flag is the whole level; a level with it is not, and the rail says so.
   */
  truncated?: boolean;
}

/** A path is segments of data: a space or a `#` in a file name is not a fragment. */
/** "1 line", not "1 lines": a one-line file is the common case in a new file. */
function countedLines(count: number): string {
  return count === 1 ? "1 line" : `${count} lines`;
}

export function pathHref(path: string): string {
  return path.split("/").map(encodeURIComponent).join("/");
}

function entryHref(base: string, ref: string, entry: TreeEntry): string {
  return `${base}/${entry.type === "dir" ? "tree" : "blob"}/${ref}/${pathHref(entry.path)}`;
}

/** How many other branches the rail names before it stops and points at the full list. */
const BRANCHES_SHOWN = 8;

/**
 * The ref's other branches, each opening the same path on that branch. Switching branch is
 * navigation, not state the page is about, so a repository with no other branch draws no
 * group at all — an empty heading would claim there is somewhere to go when there is not.
 */
function BranchRail(props: {
  base: string;
  ref: string;
  path: string;
  /** What the same path is on another branch: a directory, or a file. */
  kind: "tree" | "blob";
  branches: string[];
}) {
  const names = [...props.branches].sort((a, b) => a.localeCompare(b));
  const others = names.filter((name) => name !== props.ref);
  if (others.length === 0) return null;
  const href = (branch: string) =>
    `${props.base}/${props.kind}/${branch}${props.path ? `/${pathHref(props.path)}` : ""}`;
  return (
    <div class="rail-section">
      <p class="rail-title">
        Branches
        <span class="cluster">
          <span class="pill pill--plain">{names.length}</span>
        </span>
      </p>
      {/* The current branch is only in this list when the ref is a branch; a blob opened
          by tag or sha has no row of its own to mark. */}
      {names.includes(props.ref) ? (
        <a class="rail-link" href={href(props.ref)} aria-current="page">
          <Icon name="branch" size={15} />
          {props.ref}
        </a>
      ) : null}
      {others.slice(0, BRANCHES_SHOWN).map((branch) => (
        <a class="rail-link" href={href(branch)}>
          <Icon name="branch" size={15} />
          {branch}
        </a>
      ))}
      {others.length > BRANCHES_SHOWN ? (
        <a class="rail-link" href={`${props.base}/branches`}>
          <Icon name="branch" size={15} />
          All branches
        </a>
      ) : null}
    </div>
  );
}

/**
 * The ref's tree, expanded along the path the reader is looking at: each level lists its
 * siblings, and only the directory that contains the next path segment is descended into.
 * That is what makes it navigable — every row is a link to the directory or file it names.
 */
function TreeRail(props: {
  base: string;
  ref: string;
  levels: TreeLevel[];
  current: string;
  href: string;
  failure?: PaneFailure;
  /** A directory between the root and the current path could not be read. */
  partial?: string;
  /** The repository's branch names; absent when the read failed or was not made. */
  branches?: string[];
  /** What a branch switch opens: the file's or the directory's same path. */
  branchKind?: "tree" | "blob";
}) {
  const rows: Child[] = [];
  const walk = (depth: number) => {
    const level = props.levels[depth];
    if (!level) return;
    for (const entry of level.entries) {
      rows.push(
        <a
          class="rail-link"
          // Indent by depth rather than by padding the name with spaces, so a long name
          // is still a name and the rail keeps its own 12px inset.
          style={`padding-left: calc(var(--s3) + ${depth * 14}px)`}
          href={entryHref(props.base, props.ref, entry)}
          aria-current={entry.path === props.current ? "page" : undefined}
        >
          {entry.type === "dir" ? (
            <FolderIcon name={entry.name} size={15} />
          ) : (
            <FileIcon name={entry.name} size={15} />
          )}
          {entry.name}
        </a>,
      );
      if (entry.type === "dir" && props.levels[depth + 1]?.path === entry.path) walk(depth + 1);
    }
  };
  walk(0);

  return (
    <>
      <div class="rail-section">
        <p class="rail-title">
          Tree
          <span class="cluster">
            <span class="mono">{props.ref}</span>
          </span>
        </p>
        {props.failure ? (
          <PaneState
            what="The tree could not be read."
            failure={props.failure}
            retry={props.href}
          />
        ) : (
          rows
        )}
        {props.partial ? (
          <p class="muted small" style="padding: 6px var(--s3); margin: 0">
            {props.partial}
          </p>
        ) : null}
        {props.levels.some((level) => level.truncated) ? (
          <p class="muted small rail__truncated" style="padding: 6px var(--s3); margin: 0">
            This tree is too large to list in full; the rows stop before its end.
          </p>
        ) : null}
      </div>
      {props.branches && props.branchKind ? (
        <BranchRail
          base={props.base}
          ref={props.ref}
          path={props.current}
          kind={props.branchKind}
          branches={props.branches}
        />
      ) : null}
    </>
  );
}

/**
 * The same contract on a file. The rail is the tree of the ref, the middle is the file,
 * the right is who last touched the visible lines. This is the test that the console is a
 * view rather than a list layout: the middle pane is code, and nothing else about the
 * frame changes.
 *
 * A blob that is not text keeps the frame, the tabs and the facts, but not the code
 * gutter: there are no lines to number, and no blame worth offering — blame is the last
 * commit for each *visible line*, and every "line" of a PNG decodes to the same run of
 * U+FFFD. So the blame read, the Blame tab and the blame sections exist only for text,
 * while History stays: it is the ref's history and has nothing to say about the
 * bytes. An image is previewed from the same raw URL the Download points at; anything
 * else is named as binary and offered as a download, never decoded into a fake pane.
 */
export function BlobConsolePage(props: {
  repo: RepoSummary & { full_name: string; default_branch: string };
  ref: string;
  path: string;
  /** The blob decoded as text, or null when `isTextBlob` says it is not text. */
  text: string | null;
  /** The blob's size in bytes; text length is characters and a binary has no text. */
  size: number;
  /** The content type of a raster image the raw URL can hand the browser; SVG is not one. */
  imageType?: string;
  levels: TreeLevel[];
  blame: BlameRange[];
  /** This page's own address, so a failed pane retries exactly the read that failed. */
  href: string;
  /** The tree read answered 5xx; the rail says so instead of showing an empty tree. */
  treeFailure?: PaneFailure;
  /** A directory between the root and this file could not be read. */
  partialTree?: string;
  /** The repository's branch names, for the rail's switch list; absent when unread. */
  branches?: string[];
  /** The blame read answered 5xx; the record pane says so instead of "no blame". */
  blameFailure?: PaneFailure;
  /** Write access to the repository; the bar offers Edit only when the commit can land. */
  canWrite?: boolean;
}) {
  const base = `/${props.repo.full_name}`;
  const rawHref = `${base}/raw/${props.ref}/${pathHref(props.path)}`;
  const binary = props.text === null;
  const lines = props.text === null ? [] : props.text.split("\n");
  const highlighted =
    props.text === null ? [] : highlightLines(props.text, languageFor(props.path));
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
      who: blameAuthor(range),
      date: range.commit?.author?.date ?? range.commit?.commit?.author?.date,
    });
    if (commits.length === 6) break;
  }

  const download = (
    <a class="btn btn--sm" href={rawHref} download>
      Download
    </a>
  );

  return (
    <ConsoleShell
      rail={
        <>
          <TreeRail
            base={base}
            ref={props.ref}
            levels={props.levels}
            current={props.path}
            href={props.href}
            failure={props.treeFailure}
            partial={props.partialTree}
            branches={props.branches}
            branchKind="blob"
          />
        </>
      }
      bar={
        <>
          <h1 class="mono" style="font-size: 14.5px; font-weight: 600">
            {props.path}
          </h1>
          <span class="muted">on {props.ref}</span>
          <div class="cluster">
            {binary ? (
              download
            ) : (
              <a class="btn btn--sm" href={rawHref}>
                Raw
              </a>
            )}
            {props.canWrite ? (
              <>
                <a
                  class="btn btn--sm btn--quiet"
                  href={`${base}/delete/${props.ref}/${pathHref(props.path)}`}
                >
                  <Icon name="trash" size={15} />
                  Delete
                </a>
                {/* The editor refuses a binary blob, so offering Edit would be a button
                    that cannot do what it says. Delete still can. */}
                {binary ? null : (
                  <a
                    class="btn btn--sm btn--primary"
                    href={`${base}/edit/${props.ref}/${pathHref(props.path)}`}
                  >
                    <Icon name="pencil" size={14} />
                    Edit
                  </a>
                )}
              </>
            ) : null}
          </div>
        </>
      }
      tabs={
        <>
          <a
            class="console-tab"
            href={`${base}/blob/${props.ref}/${pathHref(props.path)}`}
            aria-current="page"
          >
            <Icon name="file" size={14} />
            Code
          </a>
          {binary ? null : (
            <a class="console-tab" href={`${base}/blame/${props.ref}/${pathHref(props.path)}`}>
              <Icon name="history" size={14} />
              Blame
            </a>
          )}
          <a class="console-tab" href={`${base}/commits/${props.ref}`}>
            <Icon name="clock" size={14} />
            History
          </a>
          {/* Find is a state of this pane, not a place: a tab would navigate away from
              the lines it is meant to search. The mock puts it at the right end of the
              strip, where the eye lands after reading the file. console.js walks the
              lines already rendered; without it the field is inert and the code is
              unchanged. */}
          {binary ? null : (
            <label class="console-find" data-find-in-file hidden>
              <Icon name="search" size={14} />
              <input
                type="search"
                placeholder="Find in file"
                aria-label="Find in file"
                data-find-input
              />
              <output class="console-find__count" data-find-count aria-live="polite" />
            </label>
          )}
        </>
      }
      listClass={binary ? undefined : "code"}
      list={
        binary ? (
          props.imageType ? (
            <div class="console-note">
              <div class="card">
                <div class="card__body card__body--tight">
                  <div class="code__preview">
                    <img src={rawHref} alt={`${props.path} (${props.imageType})`} />
                  </div>
                </div>
                <div class="card__foot">
                  <span class="side-meta" style="margin-right: auto">
                    {props.imageType} · {props.size} bytes
                  </span>
                  {download}
                </div>
              </div>
            </div>
          ) : (
            <div class="notice console-note" role="status">
              <Icon name="file" size={18} />
              <div style="flex: 1">
                <strong>Binary file</strong>
                <p class="side-meta" style="margin: var(--s1) 0 0">
                  {props.size} bytes · no preview for this file type
                </p>
              </div>
              {download}
            </div>
          )
        ) : (
          <>
            {lines.map((line, index) => (
              <div class="code__line">
                <span>{index + 1}</span>
                <code
                  dangerouslySetInnerHTML={{
                    __html: line === "" ? " " : (highlighted[index] ?? " "),
                  }}
                />
              </div>
            ))}
          </>
        )
      }
      side={
        <>
          <section class="con__sect">
            <h2 class="con__sect-head">File</h2>
            <div class="con__sect-body">
              {binary ? (
                <p class="side-meta">
                  <strong>{props.imageType ? "Image" : "Binary"}</strong> · {props.size} bytes
                </p>
              ) : (
                <p class="side-meta">
                  <strong>{lines.length}</strong> lines · {props.text?.length} bytes
                </p>
              )}
              <p class="side-meta">
                <strong>Ref</strong> <code>{props.ref}</code>
              </p>
              <p class="side-meta">
                <strong>Path</strong> <span class="mono">{props.path}</span>
              </p>
            </div>
          </section>
          {/* Blame is per line, so a binary blob has neither the section nor a read that
              could fill it. The file's own facts above are what the pane knows. */}
          {binary ? null : (
            <>
              {/* A failed read is already named in "Last touched", and blame is bounded by
                  its own walk: the pane shows the ranges it was given and says nothing
                  about line ranges it never saw. */}
              {props.blameFailure || props.blame.length === 0 ? null : (
                <section class="con__sect">
                  <h2 class="con__sect-head">
                    Blame
                    <span class="cluster">
                      <a class="small" href={`${base}/blame/${props.ref}/${pathHref(props.path)}`}>
                        Full blame
                      </a>
                    </span>
                  </h2>
                  <div class="con__sect-body">
                    {props.blame.slice(0, BLAME_RANGES_SHOWN).map((range) => (
                      <p class="side-meta">
                        <span>
                          {range.start_line === range.end_line
                            ? `line ${range.start_line}`
                            : `lines ${range.start_line}–${range.end_line}`}
                        </span>
                        <span>·</span>
                        {range.commit?.sha ? (
                          <a class="mono" href={`${base}/commit/${range.commit.sha}`}>
                            {range.commit.sha.slice(0, 7)}
                          </a>
                        ) : (
                          <span class="mono">—</span>
                        )}
                        <span>·</span>
                        <span>{blameAuthor(range)}</span>
                      </p>
                    ))}
                  </div>
                </section>
              )}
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
            </>
          )}
          <section class="con__sect">
            <h2 class="con__sect-head">Actions</h2>
            <div class="con__sect-body">
              <div class="cluster">
                {binary ? (
                  download
                ) : (
                  <>
                    <a
                      class="btn btn--sm"
                      href={`${base}/blame/${props.ref}/${pathHref(props.path)}`}
                    >
                      Blame
                    </a>
                    <a class="btn btn--sm" href={rawHref}>
                      Raw
                    </a>
                  </>
                )}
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
            {binary ? `${props.size} bytes` : countedLines(lines.length)} · {props.ref}
          </span>
          <div class="cluster">
            <span>{props.canWrite ? "changes commit here" : "read-only console"}</span>
          </div>
        </>
      }
    />
  );
}

/**
 * A directory in the same frame as everything else. The rail is still the tree (so a
 * reader can navigate without going back), the middle is the listing, the right is what
 * the directory contains. Opening `/blob/<ref>/<dir>` therefore stays in the console
 * instead of handing the reader to a different page.
 */
export function DirectoryConsolePage(props: {
  repo: RepoSummary & { full_name: string; default_branch: string };
  ref: string;
  path: string;
  entries: TreeEntry[];
  levels: TreeLevel[];
  /** This page's own address, so a failed pane retries exactly the read that failed. */
  href: string;
  /** The tree read answered 5xx; the rail says so instead of showing an empty tree. */
  treeFailure?: PaneFailure;
  /** A directory between the root and this one could not be read. */
  partialTree?: string;
  /** The repository's branch names, for the rail's switch list; absent when unread. */
  branches?: string[];
  /** Write access: the bar offers New file and Upload only when a commit can land. */
  canWrite?: boolean;
  /**
   * The server stopped listing this directory. What is on screen is not all of it, and the
   * remainder cannot be counted — Enroute truncates the answer rather than paginate it — so
   * the pane says only what it knows.
   */
  truncated?: boolean;
}) {
  const base = `/${props.repo.full_name}`;
  const dirs = props.entries.filter((entry) => entry.type === "dir").length;
  const files = props.entries.length - dirs;
  const parent = props.path.split("/").slice(0, -1).join("/");
  const title = props.path ? `${props.repo.name}/${props.path}` : props.repo.name;

  return (
    <ConsoleShell
      rail={
        <>
          <TreeRail
            base={base}
            ref={props.ref}
            levels={props.levels}
            current={props.path}
            href={props.href}
            failure={props.treeFailure}
            partial={props.partialTree}
            branches={props.branches}
            branchKind="tree"
          />
        </>
      }
      bar={
        <>
          <h1 class="mono" style="font-size: 14.5px; font-weight: 600">
            {title}
          </h1>
          <span class="muted">on {props.ref}</span>
          <div class="cluster">
            <a class="btn btn--sm" href={`${base}/commits/${props.ref}`}>
              <Icon name="history" size={15} />
              History
            </a>
            {props.canWrite ? (
              <>
                <a
                  class="btn btn--sm"
                  href={`${base}/upload/${props.ref}${props.path ? `/${pathHref(props.path)}` : ""}`}
                >
                  <Icon name="upload" size={15} />
                  Upload
                </a>
                <a
                  class="btn btn--sm btn--primary"
                  href={`${base}/new/${props.ref}${props.path ? `/${pathHref(props.path)}` : ""}`}
                >
                  <Icon name="plus" size={15} />
                  New file
                </a>
              </>
            ) : null}
          </div>
        </>
      }
      tabs={
        <>
          <a
            class="console-tab"
            href={`${base}/tree/${props.ref}${props.path ? `/${pathHref(props.path)}` : ""}`}
            aria-current="page"
          >
            <Icon name="file" size={14} />
            Code
          </a>
          <a class="console-tab" href={`${base}/commits/${props.ref}`}>
            <Icon name="clock" size={14} />
            History
          </a>
        </>
      }
      list={
        props.entries.length === 0 ? (
          <PaneState what="This directory is empty." />
        ) : (
          <>
            {props.path ? (
              <a
                class="crow crow--file"
                href={`${base}/tree/${props.ref}${parent ? `/${pathHref(parent)}` : ""}`}
              >
                <FolderIcon size={16} />
                <span class="crow-title">..</span>
                <span class="crow-meta">Parent directory</span>
              </a>
            ) : null}
            {props.truncated ? (
              <p class="notice notice--warn console-note" role="status">
                <Icon name="circle-alert" size={16} />
                <span>
                  This directory is too large to list in full. The rows stop where the server
                  stopped, and the rest is not counted.
                </span>
              </p>
            ) : null}
            {props.entries.map((entry) => (
              <a class="crow crow--file" href={entryHref(base, props.ref, entry)}>
                {entry.type === "dir" ? (
                  <FolderIcon name={entry.name} size={16} />
                ) : (
                  <FileIcon name={entry.name} size={16} />
                )}
                <span class="crow-title">
                  {entry.name}
                  {entry.type === "dir" ? "/" : ""}
                </span>
                <span class="crow-meta">{entry.type === "dir" ? "Directory" : "File"}</span>
              </a>
            ))}
          </>
        )
      }
      side={
        <>
          <section class="con__sect">
            <h2 class="con__sect-head">Directory</h2>
            <div class="con__sect-body">
              <p class="side-meta">
                <strong>{dirs}</strong> {dirs === 1 ? "folder" : "folders"}
              </p>
              <p class="side-meta">
                <strong>{files}</strong> {files === 1 ? "file" : "files"}
              </p>
              <p class="side-meta">
                <strong>Ref</strong> <code>{props.ref}</code>
              </p>
              <p class="side-meta">
                <strong>Path</strong> <span class="mono">{props.path || "/"}</span>
              </p>
            </div>
          </section>
          <section class="con__sect">
            <h2 class="con__sect-head">Actions</h2>
            <div class="con__sect-body">
              <div class="cluster">
                <a class="btn btn--sm" href={`${base}/commits/${props.ref}`}>
                  History
                </a>
              </div>
            </div>
          </section>
        </>
      }
      foot={
        <>
          <span class="mono">{props.path || "/"}</span>
          <span class="sep">|</span>
          <span>
            {dirs} {dirs === 1 ? "folder" : "folders"} · {files} {files === 1 ? "file" : "files"} ·{" "}
            {props.ref}
          </span>
          <div class="cluster">
            <span>{props.canWrite ? "changes commit here" : "read-only console"}</span>
          </div>
        </>
      }
    />
  );
}

export interface BlameLine {
  line_number: number;
  content: string;
  commit_sha: string;
  commit: { author: { name: string; date: string } };
}

/**
 * Blame is a mode of the file, not a separate page (0062). The rail stays the ref's tree
 * and the middle is still one line per row; only the gutter changes from a number to the
 * commit that last touched the line. Consecutive lines from one commit name it once, so a
 * range reads as a range.
 */
export function BlameConsolePage(props: {
  repo: RepoSummary & { full_name: string; default_branch: string };
  ref: string;
  path: string;
  lines: BlameLine[];
  levels: TreeLevel[];
  /** This page's own address, so a failed pane retries exactly the read that failed. */
  href: string;
  treeFailure?: PaneFailure;
  partialTree?: string;
  /** The repository's branch names, for the rail's switch list; absent when unread. */
  branches?: string[];
}) {
  const base = `/${props.repo.full_name}`;
  const highlighted = highlightLines(
    props.lines.map((line) => line.content).join("\n"),
    languageFor(props.path),
  );
  const commits = new Map<string, { who: string; date: string; count: number }>();
  for (const line of props.lines) {
    const entry = commits.get(line.commit_sha) ?? {
      who: line.commit.author.name,
      date: line.commit.author.date,
      count: 0,
    };
    entry.count += 1;
    commits.set(line.commit_sha, entry);
  }

  return (
    <ConsoleShell
      rail={
        <>
          <TreeRail
            base={base}
            ref={props.ref}
            levels={props.levels}
            current={props.path}
            href={props.href}
            failure={props.treeFailure}
            partial={props.partialTree}
            branches={props.branches}
            branchKind="blob"
          />
        </>
      }
      bar={
        <>
          <h1 class="mono" style="font-size: 14.5px; font-weight: 600">
            {props.path}
          </h1>
          <span class="muted">on {props.ref}</span>
          <div class="cluster">
            <a class="btn btn--sm" href={`${base}/raw/${props.ref}/${pathHref(props.path)}`}>
              Raw
            </a>
          </div>
        </>
      }
      tabs={
        <>
          <a class="console-tab" href={`${base}/blob/${props.ref}/${pathHref(props.path)}`}>
            <Icon name="file" size={14} />
            Code
          </a>
          <a
            class="console-tab"
            href={`${base}/blame/${props.ref}/${pathHref(props.path)}`}
            aria-current="page"
          >
            <Icon name="history" size={14} />
            Blame
          </a>
          <a class="console-tab" href={`${base}/commits/${props.ref}`}>
            <Icon name="clock" size={14} />
            History
          </a>
        </>
      }
      listClass="code code--blame"
      list={props.lines.map((line, index) => (
        <div class="code__line">
          <span class="blame__who">
            {index === 0 || props.lines[index - 1]?.commit_sha !== line.commit_sha
              ? `${line.commit_sha.slice(0, 7)} ${line.commit.author.name}`
              : ""}
          </span>
          <span>{line.line_number}</span>
          <code
            dangerouslySetInnerHTML={{
              __html: line.content === "" ? " " : (highlighted[index] ?? " "),
            }}
          />
        </div>
      ))}
      side={
        <>
          <section class="con__sect">
            <h2 class="con__sect-head">File</h2>
            <div class="con__sect-body">
              <p class="side-meta">
                <strong>{props.lines.length}</strong> lines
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
              Commits
              <span class="cluster">
                <span class="pill pill--plain">{commits.size}</span>
              </span>
            </h2>
            <div class="con__sect-body">
              {[...commits.entries()].map(([sha, commit]) => (
                <p class="side-meta">
                  <code>{sha.slice(0, 7)}</code>
                  <span>
                    {commit.who} · {commit.count} {commit.count === 1 ? "line" : "lines"}
                  </span>
                </p>
              ))}
            </div>
          </section>
          <section class="con__sect">
            <h2 class="con__sect-head">Actions</h2>
            <div class="con__sect-body">
              <div class="cluster">
                <a class="btn btn--sm" href={`${base}/blob/${props.ref}/${pathHref(props.path)}`}>
                  Code
                </a>
                <a class="btn btn--sm" href={`${base}/raw/${props.ref}/${pathHref(props.path)}`}>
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
            {countedLines(props.lines.length)} · {props.ref}
          </span>
          <div class="cluster">
            <span>read-only console</span>
          </div>
        </>
      }
    />
  );
}

export interface CommitSummaryRow {
  sha: string;
  message: string;
  author: string;
  date: string;
}

const firstLine = (message: string) => message.split("\n")[0] ?? "";

function codeTabs(props: { base: string; ref: string; active: "code" | "history" }) {
  return (
    <>
      <a
        class="console-tab"
        href={`${props.base}/tree/${props.ref}`}
        aria-current={props.active === "code" ? "page" : undefined}
      >
        <Icon name="file" size={14} />
        Code
      </a>
      <a
        class="console-tab"
        href={`${props.base}/commits/${props.ref}`}
        aria-current={props.active === "history" ? "page" : undefined}
      >
        <Icon name="clock" size={14} />
        History
      </a>
    </>
  );
}

/** The ref a history belongs to, and the way out to the branches it is one of. */
function RefRail(props: { base: string; ref: string; active?: boolean }) {
  return (
    <div class="rail-section">
      <p class="rail-title">Ref</p>
      <a
        class="rail-link"
        href={`${props.base}/commits/${props.ref}`}
        aria-current={props.active ? "page" : undefined}
      >
        <Icon name="branch" size={15} />
        {props.ref}
      </a>
      <a class="rail-link" href={`${props.base}/branches`}>
        <Icon name="branch" size={15} />
        All branches
      </a>
    </div>
  );
}

/**
 * A ref's history in the console. The middle pane is one dense row per commit: the commit
 * glyph, the abbreviation a person quotes, the subject, who, and when. The row is the
 * link, so the whole list is navigable without a table.
 */
export function CommitsConsolePage(props: {
  repo: RepoSummary & { full_name: string; default_branch: string };
  ref: string;
  commits: CommitSummaryRow[];
}) {
  const base = `/${props.repo.full_name}`;
  const newest = props.commits[0];

  return (
    <ConsoleShell
      rail={
        <>
          <RefRail base={base} ref={props.ref} active />
        </>
      }
      bar={
        <>
          <h1>Commits</h1>
          <span class="muted">on {props.ref}</span>
          <div class="cluster">
            <a class="btn btn--sm" href={`${base}/tree/${props.ref}`}>
              <Icon name="file" size={15} />
              Browse files
            </a>
          </div>
        </>
      }
      tabs={codeTabs({ base, ref: props.ref, active: "history" })}
      list={
        props.commits.length === 0 ? (
          <PaneState what="This branch has no commits." />
        ) : (
          props.commits.map((commit) => (
            <a class="crow" href={`${base}/commit/${commit.sha}`}>
              <Icon name="commit" size={16} />
              <span class="num">{commit.sha.slice(0, 7)}</span>
              <span class="crow-title">{firstLine(commit.message)}</span>
              <span class="crow-meta">{commit.author}</span>
              <span class="crow-meta">
                <RelativeTime value={commit.date} />
              </span>
            </a>
          ))
        )
      }
      side={
        <>
          <section class="con__sect">
            <h2 class="con__sect-head">Ref</h2>
            <div class="con__sect-body">
              <p class="side-meta">
                <strong>{props.ref}</strong>
              </p>
              <p class="side-meta">
                <strong>{props.commits.length}</strong>{" "}
                {props.commits.length === 1 ? "commit" : "commits"}
              </p>
            </div>
          </section>
          {newest ? (
            <section class="con__sect">
              <h2 class="con__sect-head">Latest</h2>
              <div class="con__sect-body">
                <p class="side-meta">
                  <code>{newest.sha.slice(0, 7)}</code>
                  <span>{firstLine(newest.message)}</span>
                </p>
                <p class="side-meta">
                  <strong>{newest.author}</strong> <RelativeTime value={newest.date} />
                </p>
              </div>
            </section>
          ) : null}
          <section class="con__sect">
            <h2 class="con__sect-head">Actions</h2>
            <div class="con__sect-body">
              <div class="cluster">
                <a class="btn btn--sm" href={`${base}/tree/${props.ref}`}>
                  Browse files
                </a>
                <a class="btn btn--sm" href={`${base}/branches`}>
                  Branches
                </a>
              </div>
            </div>
          </section>
        </>
      }
      foot={
        <>
          <span class="mono">{props.ref}</span>
          <span class="sep">|</span>
          <span>
            {props.commits.length} {props.commits.length === 1 ? "commit" : "commits"}
          </span>
          <div class="cluster">
            <span>newest first</span>
          </div>
        </>
      }
    />
  );
}

/**
 * One commit in the console: the changed files are the rail, the message and the patch are
 * the middle, and the commit's own facts are the record. The patch keeps the framework's
 * diff rows, so a commit looks like the files page of a pull request rather than a second
 * way of drawing a change.
 */
export function CommitConsolePage(props: {
  repo: RepoSummary & { full_name: string; default_branch: string };
  sha: string;
  message: string;
  author: string;
  date: string;
  files: Array<{ filename: string; status: string; additions: number; deletions: number }>;
  diff?: string;
}) {
  const base = `/${props.repo.full_name}`;
  const additions = props.files.reduce((sum, file) => sum + file.additions, 0);
  const deletions = props.files.reduce((sum, file) => sum + file.deletions, 0);
  const subject = firstLine(props.message);
  const body = props.message.split("\n").slice(1).join("\n").trim();

  return (
    <ConsoleShell
      wide
      rail={
        <>
          <div class="rail-section">
            <p class="rail-title">
              Files changed
              <span class="cluster">
                <span class="pill pill--plain">{props.files.length}</span>
              </span>
            </p>
            {props.files.length === 0 ? (
              <p class="muted small" style="padding: 6px var(--s3); margin: 0">
                No files changed.
              </p>
            ) : (
              props.files.map((file) => (
                <a class="rail-link" href={`${base}/blob/${props.sha}/${pathHref(file.filename)}`}>
                  <FileIcon name={file.filename} size={15} />
                  <span class="rail-path">{file.filename}</span>
                  <span class="n">{file.additions + file.deletions}</span>
                </a>
              ))
            )}
          </div>
        </>
      }
      bar={
        <>
          <h1>{subject || props.sha.slice(0, 7)}</h1>
          <span class="muted">
            {props.author} · <RelativeTime value={props.date} />
          </span>
          <div class="cluster">
            <a class="btn btn--sm" href={`${base}/tree/${props.sha}`}>
              <Icon name="file" size={15} />
              Browse files
            </a>
          </div>
        </>
      }
      tabs={codeTabs({ base, ref: props.sha, active: "history" })}
      listClass="commit"
      list={
        <>
          <div class="commit-view">
            <h2 class="commit-view__title">{subject}</h2>
            {body ? <pre class="commit-view__body">{body}</pre> : null}
            <p class="commit-view__meta">
              <code>{props.sha.slice(0, 7)}</code> · {props.author} ·{" "}
              <RelativeTime value={props.date} />
            </p>
          </div>
          <DiffView
            text={props.diff}
            empty="This commit has no diff to show: nothing changed, or it could not be read."
          />
        </>
      }
      side={
        <>
          <section class="con__sect">
            <h2 class="con__sect-head">Commit</h2>
            <div class="con__sect-body">
              <p class="side-meta">
                <code>{props.sha}</code>
              </p>
              <p class="side-meta">
                <strong>{props.author}</strong> <RelativeTime value={props.date} />
              </p>
            </div>
          </section>
          <section class="con__sect">
            <h2 class="con__sect-head">
              Changes
              <span class="cluster">
                <span class="pill pill--plain">{props.files.length}</span>
              </span>
            </h2>
            <div class="con__sect-body">
              <p class="side-meta">
                <span class="diff-add">+{additions}</span>{" "}
                <span class="diff-del">−{deletions}</span>
              </p>
            </div>
          </section>
          <section class="con__sect">
            <h2 class="con__sect-head">Actions</h2>
            <div class="con__sect-body">
              <div class="cluster">
                <a class="btn btn--sm" href={`${base}/tree/${props.sha}`}>
                  Browse files
                </a>
                <a class="btn btn--sm" href={`${base}/commits/${props.repo.default_branch}`}>
                  History
                </a>
              </div>
            </div>
          </section>
        </>
      }
      foot={
        <>
          <span class="mono">{props.sha.slice(0, 7)}</span>
          <span class="sep">|</span>
          <span>
            {props.files.length} {props.files.length === 1 ? "file" : "files"} · +{additions} −
            {deletions}
          </span>
          <div class="cluster">
            <span>{props.author}</span>
          </div>
        </>
      }
    />
  );
}

/**
 * Editing a file in the console (D10's "apply your policy first"): the tree stays in the
 * rail so a reader can leave without losing the repository, the text is the middle pane,
 * and the commit message sits where the status line would. One form, no scripting: the
 * browser posts the whole file and the server makes one commit.
 */
export function EditFileConsolePage(props: {
  repo: RepoSummary & { full_name: string; default_branch: string };
  ref: string;
  path: string;
  text: string;
  sha: string;
  levels: TreeLevel[];
  /** The API's refusal, shown above the text so the edit is not lost. */
  error?: string;
  /**
   * The branch forbids direct pushes, so the commit lands on a new branch and opens a
   * pull request. The form says so before the button does anything.
   */
  propose?: boolean;
  /** A file that does not exist yet: the name is free, and there is nothing to delete. */
  newFile?: boolean;
  href: string;
  treeFailure?: PaneFailure;
  partialTree?: string;
}) {
  const base = `/${props.repo.full_name}`;
  const blob = `${base}/blob/${props.ref}/${pathHref(props.path)}`;
  // Cancelling a file that does not exist yet has nothing to go back to but its directory.
  const cancelHref = props.newFile
    ? `${base}/tree/${props.ref}${
        props.path.includes("/") ? `/${pathHref(props.path.replace(/\/[^/]*$/, ""))}` : ""
      }`
    : blob;
  const lines = props.text.split("\n").length;

  return (
    <ConsoleShell
      rail={
        <>
          <TreeRail
            base={base}
            ref={props.ref}
            levels={props.levels}
            current={props.path}
            href={props.href}
            failure={props.treeFailure}
            partial={props.partialTree}
          />
        </>
      }
      bar={
        <>
          <h1 class="mono" style="font-size: 14.5px; font-weight: 600">
            {props.newFile ? "New file" : `Editing ${props.path}`}
          </h1>
          <span class="muted">on {props.ref}</span>
          <div class="cluster">
            <a class="btn btn--sm" href={cancelHref}>
              Cancel
            </a>
          </div>
        </>
      }
      listClass="editor"
      list={
        // The path the page was opened for: the commit message starts as "Update <path>",
        // and a changed name is turned into "Rename <old> to <new>" by console.js. A new
        // file has no old name to rename from. An error page has already replaced the
        // default with the submitted path, so it has no safe original to name.
        <form
          class="editor__form"
          method="post"
          data-rename-from={props.newFile || props.error ? undefined : props.path}
        >
          {props.propose ? <input type="hidden" name="mode" value="propose" /> : null}
          {props.error ? (
            <p class="notice notice--fail editor__error" role="alert">
              <Icon name="x" size={16} />
              <span>{props.error}</span>
              {/* A conflict is resolved by reading the file again; the text above is
                  still the reader's, so the way out is one click, not a retype. */}
              <a class="btn btn--sm" href={props.href}>
                Reload
              </a>
            </p>
          ) : null}
          <label class="field editor__path">
            <span class="field__label">File name</span>
            <input
              class="input mono"
              name="path"
              value={props.path}
              required
              placeholder="path/to/file.ext"
            />
          </label>
          <textarea
            class="editor__text"
            name="content"
            spellcheck={false}
            aria-label={`Contents of ${props.path}`}
          >
            {props.text}
          </textarea>
          <div class="editor__foot">
            <input type="hidden" name="sha" value={props.sha} />
            <label class="field editor__message">
              <span class="field__label">Commit message</span>
              <input
                class="input"
                name="message"
                value={`${props.newFile ? "Add" : "Update"} ${props.path || "file"}`}
                maxlength={200}
                required
              />
            </label>
            <button class="btn btn--primary" type="submit">
              {props.propose
                ? "Propose changes"
                : props.newFile
                  ? "Commit new file"
                  : "Commit changes"}
            </button>
          </div>
        </form>
      }
      side={
        <>
          <section class="con__sect">
            <h2 class="con__sect-head">File</h2>
            <div class="con__sect-body">
              <p class="side-meta">
                <strong>{lines}</strong> {lines === 1 ? "line" : "lines"} · {props.text.length}{" "}
                bytes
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
            <h2 class="con__sect-head">Note</h2>
            <div class="con__sect-body">
              <p class="small muted">
                {props.propose
                  ? `${props.ref} is protected, so the commit goes to a new branch and opens a pull request.`
                  : `The commit is made on ${props.ref} by Korrekt.`}
              </p>
            </div>
          </section>
          <section class="con__sect">
            <h2 class="con__sect-head">Actions</h2>
            <div class="con__sect-body">
              <div class="cluster">
                <a class="btn btn--sm" href={cancelHref}>
                  Cancel
                </a>
                {props.newFile ? null : (
                  <>
                    <a
                      class="btn btn--sm"
                      href={`${base}/raw/${props.ref}/${pathHref(props.path)}`}
                    >
                      Raw
                    </a>
                    <a
                      class="btn btn--sm btn--quiet"
                      href={`${base}/delete/${props.ref}/${pathHref(props.path)}`}
                    >
                      <Icon name="trash" size={15} />
                      Delete file
                    </a>
                  </>
                )}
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
            {countedLines(lines)} · editing {props.ref}
          </span>
          <div class="cluster">
            <span>one commit, no local changes</span>
          </div>
        </>
      }
    />
  );
}
