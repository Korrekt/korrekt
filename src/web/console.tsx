import type { Child } from "hono/jsx";

import { FileIcon, FolderIcon } from "./file-icon";
import { highlightLines, languageFor } from "../lib/highlight";
import { Icon, type IconName } from "./icons";
import {
  Avatar,
  CompactTime,
  DiffView,
  Empty,
  FilterToggle,
  LabelChip,
  Markdown,
  RelativeTime,
  sortLabels,
  type IssueSummary,
  type RepoSummary,
  type RequirementRow,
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

/**
 * One reference a record's text made, as the API answers it (0071).
 *
 * `title`, `kind` and `state` are resolved only inside this repository. Another
 * repository's record was never read here, so the pane draws the name the author wrote and
 * claims nothing more.
 */
export interface LinkedRecord {
  repository: string;
  number: number;
  kind?: "issue" | "pull" | null;
  title?: string | null;
  state?: string | null;
}

/**
 * The `Linked` fact row (0071): references recorded when a body or comment was written.
 *
 * It is not a scan, so an empty row means "nothing was written", which is why the row is
 * absent rather than saying "none": there is no read to fail and nothing to report.
 */
export function LinkedFact(props: {
  /** This repository's key, to tell its own numbers from another repository's. */
  repo: string;
  /** This console's base path, so a same-repository reference opens its own console. */
  base: string;
  links?: LinkedRecord[];
  failure?: PaneFailure;
}) {
  if (props.failure) {
    return (
      <div class="con__fact">
        <dt>Linked</dt>
        <dd class="muted">The references could not be read: {props.failure.message}</dd>
      </div>
    );
  }
  const links = props.links ?? [];
  if (links.length === 0) return null;

  return (
    <div class="con__fact">
      <dt>Linked</dt>
      <dd class="stack stack--tight">
        {links.map((link) => {
          const here = link.repository === props.repo;
          return (
            <div class="cluster" style="gap: var(--s2); min-width: 0">
              {here ? (
                <a
                  class="mono"
                  href={`${props.base}/${link.kind === "pull" ? "pulls" : "issues"}?selected=${
                    link.number
                  }`}
                >
                  #{link.number}
                </a>
              ) : (
                <span class="mono">
                  {link.repository}#{link.number}
                </span>
              )}
              {link.title ? (
                <span
                  class="muted"
                  style="overflow: hidden; text-overflow: ellipsis; white-space: nowrap"
                >
                  {link.title}
                </span>
              ) : null}
              {link.state && link.state !== "open" ? (
                <span class="muted">· {link.state}</span>
              ) : null}
            </div>
          );
        })}
      </dd>
    </div>
  );
}

export interface ConsoleShellProps {
  rail: Child;
  bar: Child;
  tabs?: Child;
  list: Child;
  /** The middle pane's own class: the code page adds `.code` so each child is a line. */
  listClass?: string;
  /** The commit console keeps the wider rail and record pane the mock draws. */
  wide?: boolean;
  /**
   * The record pane is the place the record is read: its conversation, its reply, its
   * facts. `console--thread` splits the width left by the rail evenly between the list and
   * that pane, so neither is the narrow one. Below 1180 the rail becomes the `Filters`
   * disclosure in the bar, because filtering must not become URL-only.
   */
  thread?: boolean;
  /**
   * A record is selected. Below 900px there is no room for the list and the pane at once,
   * so this class makes the pane the page; the back link is where the list comes back.
   */
  reading?: boolean;
  /** Where the back link returns to — the same list, without `selected`. */
  backHref?: string;
  backLabel?: string;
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
    ? `console console--thread${props.reading ? " console--reading" : ""}`
    : props.wide
      ? "console console--wide"
      : "console";

  return (
    <div class={shell}>
      {/* Below 1180 the thread drops the rail column; this checkbox, with the label in
          the bar, brings it back as a strip. It is the desk's disclosure, reused: the
          checkbox is the state, the label is the button, and no script is involved. Above
          1180 the rail is a column and neither is drawn. */}
      {props.thread ? (
        <input class="visually-hidden console-filters" type="checkbox" id="console-filters" />
      ) : null}
      <aside class="console-rail" aria-label="Filters">
        {props.rail}
      </aside>
      {/* Without tabs the list is the grid's second child; naming that shape keeps the
          `1fr` row from being an empty third row the list never reaches. */}
      <section
        class={props.tabs ? "console-main" : "console-main console-main--no-tabs"}
        aria-label="Records"
      >
        <div class="console-bar">
          {props.thread ? (
            <FilterToggle detached id="console-filters" label="Filters" openLabel="Hide filters" />
          ) : null}
          {props.bar}
        </div>
        {props.tabs ? <div class="console-tabs">{props.tabs}</div> : null}
        <div class={props.listClass ? `console-list ${props.listClass}` : "console-list"}>
          {props.list}
        </div>
      </section>
      <aside class="console-side" aria-label="Record">
        {props.reading && props.backHref ? (
          <a class="con__back" href={props.backHref}>
            <Icon name="arrow-left" size={15} />
            {props.backLabel ?? "Back to list"}
          </a>
        ) : null}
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
  return [...counts.entries()].sort((a, b) =>
    a[0].localeCompare(b[0], undefined, { sensitivity: "base", numeric: true }),
  );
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
  // Alphabetical, not by usage: a filter you scan is a filter you can find. The counts stay
  // in the row, so "which is used most" is still one glance away.
  return [...counts.entries()].sort((a, b) =>
    a[0].localeCompare(b[0], undefined, { sensitivity: "base", numeric: true }),
  );
}

interface RailLabel {
  name: string;
  count: number;
  color: string;
}

/**
 * The rail's label rows, with scoped labels lifted under their scope.
 *
 * `Risk::High`, `Risk::Medium` and `Risk::Low` are one decision read three ways; flat, the
 * reader diffs the prefixes of nine rows to find that out. The rows still filter on the
 * full name — `Risk::High` is the label and `Risk` is not. A name with an empty half
 * (`::High`, `Risk::`) is not scoped at all: it is a name with a double colon in it, and
 * both the chip and the rail leave it whole.
 */
function railLabels(tallies: Array<[string, { count: number; color: string }]>) {
  const plain: RailLabel[] = [];
  const scopes = new Map<string, Array<RailLabel & { value: string }>>();
  for (const [name, entry] of tallies) {
    const [scope, ...rest] = name.split("::");
    const value = rest.join("::");
    if (!scope || !value) {
      plain.push({ name, ...entry });
      continue;
    }
    scopes.set(scope, [...(scopes.get(scope) ?? []), { name, value, ...entry }]);
  }
  const groups = [...scopes.entries()]
    .map(([scope, rows]) => ({ scope, rows }))
    .sort((a, b) => a.scope.localeCompare(b.scope, undefined, { sensitivity: "base" }));
  return { plain, groups };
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
  /** What people reacted with, drawn as counts beside the comment (0081). */
  reactions?: ReactionSummaryJson;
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
  /** What people reacted with on this act (0081), drawn as counts in its head. */
  reactions?: ReactionSummaryJson;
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
              {item.reactions && item.reactions.total_count > 0 ? (
                <span class="cluster" style="gap: var(--s1); margin-left: auto">
                  {REACTIONS.filter(
                    (reaction) => (item.reactions?.[reaction.content] ?? 0) > 0,
                  ).map((reaction) => (
                    <span class="pill" title={reaction.label}>
                      <span aria-hidden="true">{reaction.glyph}</span>
                      <span class="num">{item.reactions?.[reaction.content] ?? 0}</span>
                    </span>
                  ))}
                </span>
              ) : null}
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
  /** The capacities this reviewer may approve as; one is a fact, more are a choice (0030). */
  capacities?: Array<{ key: string; label: string }>;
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
      {props.capacities && props.capacities.length > 0 ? (
        props.capacities.length > 1 ? (
          <label class="field">
            <span class="field__label">Approving as</span>
            <select class="select" name="capacity">
              {props.capacities.map((capacity) => (
                <option value={capacity.key}>{capacity.label}</option>
              ))}
            </select>
          </label>
        ) : (
          <input type="hidden" name="capacity" value={props.capacities[0]?.key} />
        )
      ) : null}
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

/** The list itself, with the filters the reader chose and no selection. */
function issueListHref(props: { base: string; state: string; label?: string; assignee?: string }) {
  const params = new URLSearchParams();
  if (props.state !== "open") params.set("state", props.state);
  if (props.label) params.set("labels", props.label);
  if (props.assignee) params.set("assignee", props.assignee);
  const query = params.toString();
  return query ? `${props.base}/issues?${query}` : `${props.base}/issues`;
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
  /** The address names a record (`?selected=`), not just the one the console drew first. */
  reading?: boolean;
  /** The repository's labels, so the pane can set the whole set from its own picker. */
  labels?: Array<{ name: string; color: string }>;
  /** The repository's assignable people, for the same reason. */
  assignees?: Array<{ login: string }>;
  /** References recorded on the selected record's text and comments (0071). */
  links?: LinkedRecord[];
  /** The references read answered 5xx; the record and the conversation still render. */
  linksFailure?: PaneFailure;
  /** What this issue waits for and what waits for it (0082). */
  dependencies?: { blocked_by: DependencyRow[]; blocking: DependencyRow[] };
}) {
  const base = `/${props.repo.full_name}`;
  const counts = props.counts;
  const visible = props.issues.slice(0, props.limit);
  const labelTallies = tallyLabels(props.issues);
  const rail = railLabels(labelTallies);
  const repoLabels = sortLabels(props.labels ?? []);
  const listHref = issueListHref({
    base,
    state: props.state,
    label: props.label,
    assignee: props.assignee,
  });
  const people = countBy(props.issues, (issue) => issue.user?.login);
  const selected = props.selected;

  return (
    <ConsoleShell
      thread
      reading={props.reading === true}
      backHref={listHref}
      backLabel="Back to issues"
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
              {labelTallies.length > 0 ? (
                <div class="rail-section">
                  <p class="rail-title">Labels</p>
                  {rail.plain.map((row) => (
                    <a
                      class="rail-link"
                      href={`${base}/issues?labels=${encodeURIComponent(row.name)}`}
                      aria-current={props.label === row.name ? "page" : undefined}
                    >
                      <span
                        class="dot"
                        style={row.color ? `background:#${row.color}` : undefined}
                        aria-hidden="true"
                      />
                      {row.name}
                      <span class="n">{row.count}</span>
                    </a>
                  ))}
                  {rail.groups.map((group) => (
                    <>
                      <p class="rail-scope">{group.scope}</p>
                      {group.rows.map((row) => (
                        <a
                          class="rail-link rail-link--scoped"
                          href={`${base}/issues?labels=${encodeURIComponent(row.name)}`}
                          aria-current={props.label === row.name ? "page" : undefined}
                          title={row.name}
                        >
                          <span
                            class="dot"
                            style={row.color ? `background:#${row.color}` : undefined}
                            aria-hidden="true"
                          />
                          <span class="visually-hidden">{group.scope}::</span>
                          {row.value}
                          <span class="n">{row.count}</span>
                        </a>
                      ))}
                    </>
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
          {/* The masthead's scope and the heading already name the repository; at a
              phone's width this copy was taking the room the actions need. */}
          <span class="muted console-bar__repo">{props.repo.full_name}</span>
          {/* The rail filters by labels and milestones; the pages that create and edit them
              were reachable only from each other, so neither could be found from here. */}
          <div class="cluster">
            <a class="btn btn--sm btn--quiet" href={`${base}/labels`}>
              Labels
            </a>
            <a class="btn btn--sm btn--quiet" href={`${base}/milestones`}>
              Milestones
            </a>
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
                    <LabelChip name={label.name} color={label.color} />
                  ))}
                </span>
                <span class="crow-meta">
                  <Icon name="comment" size={14} />
                  {issue.comments}
                  {/* The author and age are the pane's head at a narrow width; at this
                      width they were taking the room the title needed. */}
                  <span class="crow-byline">
                    {" · "}
                    {issue.user?.login ?? "unknown"}
                    {" · "}
                    <CompactTime value={issue.updated_at} />
                  </span>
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
                  and a pane that reads a line twice spends the room the reply needs.
                  The labels are a fact row below, beside the picker that edits them. */}
              <ReactionStrip
                summary={(selected as { reactions?: ReactionSummaryJson }).reactions}
                action={`${base}/issues/${selected.number}/react`}
                next={props.href}
                viewer={props.viewer}
              />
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
                  ...(comment.reactions ? { reactions: comment.reactions } : {}),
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

            {/* The facts rail's pickers, at the rail's own rhythm: the summary sits beside
                the value it edits, and the checked boxes submit the complete set. */}
            <dl class="con__facts">
              <div class="con__fact">
                <dt>Labels</dt>
                <dd class="cluster" style="gap: var(--s2)">
                  {selected.labels.length === 0 ? <span class="muted">none</span> : null}
                  {selected.labels.map((label) => (
                    <LabelChip name={label.name} color={label.color} />
                  ))}
                  {props.canWrite && repoLabels.length > 0 ? (
                    <details class="facts-picker">
                      <summary aria-label="Edit labels" title="Edit labels">
                        <Icon name="gear" size={14} />
                      </summary>
                      <form
                        class="facts-panel"
                        method="post"
                        action={`${base}/issues/${selected.number}/labels`}
                      >
                        <input type="hidden" name="next" value={props.href} />
                        <div class="facts-panel__list">
                          {repoLabels.map((label) => (
                            <label class="check-row">
                              <input
                                type="checkbox"
                                name="labels"
                                value={label.name}
                                checked={selected.labels.some(
                                  (current) => current.name === label.name,
                                )}
                              />
                              <LabelChip name={label.name} color={label.color} />
                            </label>
                          ))}
                        </div>
                        <div class="facts-panel__actions">
                          <button class="btn btn--sm btn--primary" type="submit">
                            Apply
                          </button>
                        </div>
                      </form>
                    </details>
                  ) : null}
                </dd>
              </div>
              <div class="con__fact">
                <dt>Assignees</dt>
                <dd class="cluster" style="gap: var(--s2)">
                  {(selected.assignees ?? []).length === 0 ? (
                    <span class="muted">unassigned</span>
                  ) : null}
                  {(selected.assignees ?? []).map((assignee) => (
                    <span class="person">
                      <Avatar login={assignee.login} size={16} />
                      {assignee.login}
                    </span>
                  ))}
                  {props.canWrite && (props.assignees ?? []).length > 0 ? (
                    <details class="facts-picker">
                      <summary aria-label="Edit assignees" title="Edit assignees">
                        <Icon name="gear" size={14} />
                      </summary>
                      <form
                        class="facts-panel"
                        method="post"
                        action={`${base}/issues/${selected.number}/assignees`}
                      >
                        <input type="hidden" name="next" value={props.href} />
                        <div class="facts-panel__list">
                          {(props.assignees ?? []).map((user) => (
                            <label class="check-row">
                              <input
                                type="checkbox"
                                name="assignees"
                                value={user.login}
                                checked={(selected.assignees ?? []).some(
                                  (current) => current.login === user.login,
                                )}
                              />
                              <Avatar login={user.login} size={20} />
                              {user.login}
                            </label>
                          ))}
                        </div>
                        <div class="facts-panel__actions">
                          <button class="btn btn--sm btn--primary" type="submit">
                            Apply
                          </button>
                        </div>
                      </form>
                    </details>
                  ) : null}
                </dd>
              </div>
              <div class="con__fact">
                <dt>Milestone</dt>
                <dd>{selected.milestone?.title ?? "none"}</dd>
              </div>
              {props.dependencies ? (
                <DependencyFacts
                  base={base}
                  number={selected.number}
                  blockedBy={props.dependencies.blocked_by}
                  blocking={props.dependencies.blocking}
                  next={props.href}
                  canWrite={props.canWrite}
                />
              ) : null}
              <LinkedFact
                repo={props.repo.full_name}
                base={base}
                links={props.links}
                failure={props.linksFailure}
              />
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
          {/* The record is named, not placed in a count: the list's count is the next
              segment's job, and this one used to say "of 24" while the 24 were the open
              rows — a list the selected record may not be in at all. */}
          <span>
            <b>{selected ? `#${selected.number}` : "none"}</b> selected
          </span>
          {props.recordsFailure ? (
            // Zero would be a claim about the world; the count was never read. A failed
            // read is not a filter, so it is not hidden with the extra below.
            <>
              <span class="sep">|</span>
              <span>the counts could not be read</span>
            </>
          ) : (
            // The slice and the repository are the heading's and the masthead's; at a
            // phone's width they pushed `Load more` off the end of the bar.
            <span class="console-foot__extra">
              <span class="sep">|</span>
              <span>
                Showing {visible.length} of {props.issues.length} {props.state} issues
              </span>
              <span class="sep">|</span>
              <span>
                {props.repo.full_name}
                {props.label ? ` · label: ${props.label}` : ""}
                {props.assignee ? ` · assignee: ${props.assignee}` : ""}
              </span>
            </span>
          )}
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
  reactions?: ReactionSummaryJson;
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
  /** The API reports a merged pull as `state: "closed"` plus this flag. */
  merged?: boolean;
  merge_commit_sha?: string | null;
  merged_by?: { login: string } | null;
  requested_reviewers?: Array<{ login: string }>;
  requested_teams?: Array<{ name: string; html_url: string }>;
}

/** GitHub's `reactions` object: a total and one count per content (0081). */
export interface ReactionSummaryJson {
  total_count: number;
  [content: string]: number;
}

const REACTIONS: Array<{ content: string; glyph: string; label: string }> = [
  { content: "+1", glyph: "👍", label: "Thumbs up" },
  { content: "-1", glyph: "👎", label: "Thumbs down" },
  { content: "laugh", glyph: "😄", label: "Laugh" },
  { content: "hooray", glyph: "🎉", label: "Hooray" },
  { content: "confused", glyph: "😕", label: "Confused" },
  { content: "heart", glyph: "❤️", label: "Heart" },
  { content: "rocket", glyph: "🚀", label: "Rocket" },
  { content: "eyes", glyph: "👀", label: "Eyes" },
];

/**
 * Emoji on one record (0081): a pill per content somebody chose, and one menu that adds
 * or removes the reader's own. One click is one row; a second click on the same content
 * removes it, which is the toggle people expect and what the route does.
 */
export function ReactionStrip(props: {
  summary?: ReactionSummaryJson;
  action: string;
  next: string;
  viewer?: string | null;
}) {
  const chosen = REACTIONS.filter((reaction) => (props.summary?.[reaction.content] ?? 0) > 0);
  return (
    <div class="reactions">
      {chosen.map((reaction) => (
        <span class="pill" title={reaction.label}>
          <span aria-hidden="true">{reaction.glyph}</span>
          <span class="visually-hidden">{reaction.label}</span>
          <span class="num">{props.summary?.[reaction.content] ?? 0}</span>
        </span>
      ))}
      {props.viewer ? (
        <details class="menu reactions__menu">
          <summary class="menu__trigger btn btn--sm btn--quiet" aria-label="Add a reaction">
            <span aria-hidden="true">😊</span>
          </summary>
          <div class="menu__panel">
            {REACTIONS.map((reaction) => (
              <form method="post" action={props.action}>
                <input type="hidden" name="content" value={reaction.content} />
                <input type="hidden" name="next" value={props.next} />
                <button class="menu__item" type="submit">
                  <span aria-hidden="true">{reaction.glyph}</span> {reaction.label}
                  {props.summary?.[reaction.content] ? ` · ${props.summary[reaction.content]}` : ""}
                </button>
              </form>
            ))}
          </div>
        </details>
      ) : null}
    </div>
  );
}

/** An issue this one waits on, or one that waits on it (0082). */
export interface DependencyRow {
  number: number;
  title: string;
  state: string;
}

/**
 * The dependency facts, drawn as one row each — what this record waits for and what waits
 * for it. The add and remove controls sit beside the list they change, and both directions
 * read the same rows, so removing here changes the other record's page too.
 */
export function DependencyFacts(props: {
  base: string;
  number: number;
  blockedBy: DependencyRow[];
  blocking: DependencyRow[];
  next: string;
  canWrite?: boolean;
}) {
  const row = (issue: DependencyRow, action?: string) => (
    <div class="cluster" style="gap: var(--s2); min-width: 0">
      <a class="mono" href={`${props.base}/issues?selected=${issue.number}`}>
        #{issue.number}
      </a>
      <span class="muted">{issue.title}</span>
      {issue.state !== "open" ? <span class="pill">closed</span> : null}
      {action ? (
        <form method="post" action={action} style="margin-left: auto">
          <input type="hidden" name="next" value={props.next} />
          <button class="btn btn--sm btn--quiet" type="submit">
            Remove
          </button>
        </form>
      ) : null}
    </div>
  );

  return (
    <>
      <div class="con__fact">
        <dt>Blocked by</dt>
        <dd class="stack stack--tight">
          {props.blockedBy.length === 0 ? (
            <span class="muted">nothing</span>
          ) : (
            props.blockedBy.map((issue) =>
              row(
                issue,
                props.canWrite
                  ? `${props.base}/issues/${props.number}/dependencies/${issue.number}/remove`
                  : undefined,
              ),
            )
          )}
          {props.canWrite ? (
            <form
              method="post"
              action={`${props.base}/issues/${props.number}/dependencies`}
              class="cluster"
            >
              <input type="hidden" name="next" value={props.next} />
              <input
                class="input input--narrow"
                name="number"
                inputmode="numeric"
                required
                placeholder="#"
                aria-label="Issue number this one waits for"
              />
              <button class="btn btn--sm" type="submit">
                Add
              </button>
            </form>
          ) : null}
        </dd>
      </div>
      {props.blocking.length > 0 ? (
        <div class="con__fact">
          <dt>Blocking</dt>
          <dd class="stack stack--tight">{props.blocking.map((issue) => row(issue))}</dd>
        </div>
      ) : null}
    </>
  );
}

/** A check run or a commit status, in the one shape the pane draws both in. */
export interface CheckRow {
  name: string;
  state: "success" | "pending" | "neutral" | "failure";
  detail: string;
  href?: string | null;
}

/** Who a requirement accepts an approval from, in the words the merge gate uses (0030). */
function approverWords(
  requirement: RequirementRow,
  teams?: Array<{ id: string; name: string }>,
): string {
  const approvers = requirement.approvers ?? [];
  if (approvers.length === 0) return "any signed-in reviewer";
  return approvers
    .map((approver) => {
      if (approver.kind !== "team") return `@${approver.subject}`;
      const name = teams?.find((team) => team.id === approver.subject)?.name;
      return `the ${name ?? approver.subject} team`;
    })
    .join(", ");
}

function requirementMarkGlyph(satisfied: boolean): IconName {
  return satisfied ? "check" : "circle-dot";
}

/**
 * The merge gate's requirements, one line each. The old page gave every requirement four
 * lines (count, who may approve, who did); the pane keeps the mark, the name, the count
 * and — while it is unmet — who can answer it, because that is the only line a reader
 * acts on. Who already approved is in the conversation above.
 */
function MergeRequirements(props: {
  requirements: RequirementRow[];
  teams?: Array<{ id: string; name: string }>;
}) {
  return (
    <ul class="requirement-list" style="margin: 0">
      {props.requirements.map((requirement) => (
        <li class={requirement.satisfied ? "requirement met" : "requirement"}>
          <span class="visually-hidden">
            {requirement.satisfied
              ? "met: "
              : requirement.optional
                ? "optional, not met: "
                : "not met: "}
          </span>
          <span aria-hidden="true" class="requirement__mark">
            <Icon name={requirementMarkGlyph(requirement.satisfied)} size={16} />
          </span>
          <div>
            <div>
              {requirement.label}
              {requirement.path ? (
                <>
                  {" "}
                  <code>{requirement.path}</code>
                </>
              ) : null}
              {requirement.optional ? <span class="pill">Optional</span> : null}
              {!requirement.satisfied ? <span class="pill">Unmet</span> : null}
            </div>
            <div class="muted">
              {requirement.have} of {requirement.need}{" "}
              {requirement.need === 1 ? "approval" : "approvals"}
              {(requirement.satisfiedBy ?? []).length > 0
                ? ` · ${(requirement.satisfiedBy ?? []).map((login) => `@${login}`).join(", ")}`
                : ""}
              {(requirement.approvers ?? []).length > 0 || requirement.kind === "floor"
                ? ` · can approve: ${approverWords(requirement, props.teams)}`
                : ""}
              {requirement.optional && !requirement.satisfied ? " · does not block" : ""}
            </div>
          </div>
        </li>
      ))}
    </ul>
  );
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
  /** The address names a record (`?selected=`), not just the one the console drew first. */
  reading?: boolean;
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
  /**
   * The merge gate's answer: whether the pull may merge and the sentence that says why.
   * Absent means the gate was not read, so the pane offers no merge button rather than a
   * disabled one it cannot stand behind.
   */
  mergeable?: boolean;
  mergeMessage?: string;
  /** What the gate lists under the merge button (0034). */
  requirements?: RequirementRow[];
  /** The proposal this pull came from, when its head is `pr/<owner>/…` (0050). */
  proposal?: { owner: string; draft: boolean; canManage: boolean } | null;
  /** The teams that may be asked for a review, in the request form's own ids. */
  teams?: Array<{ id: string; name: string }>;
  /** The head commit's checks and statuses, rolled into one list. */
  checks?: CheckRow[];
  /** The pull's place in the merge queue, when it has one. */
  queue?: { state: string; error?: string | null };
  /**
   * The capacities this viewer may approve as (0030). One option is a hidden field, more
   * than one is a choice — the same rule the record's own page used.
   */
  capacities?: Array<{ key: string; label: string }>;
  /** Standing holds (0076): reviewers whose newest verdict asked for changes. */
  holds?: Array<{ id: number; login: string }>;
  /** Write access, which is what makes a dismissal possible (0076). */
  canDismiss?: boolean;
  /** References recorded on the pull's text and its comments (0071). */
  links?: LinkedRecord[];
  /** The references read answered 5xx; the pull itself still renders. */
  linksFailure?: PaneFailure;
}) {
  const base = `/${props.repo.full_name}`;
  const counts = props.counts;
  const visible = props.pulls.slice(0, props.limit);
  const authors = countBy(props.pulls, (pull) => pull.user?.login);
  const selected = props.selected;
  const checks = props.checks ?? [];
  const merged = selected?.state === "merged";
  const listHref = `${base}/pulls${props.state === "open" ? "" : `?state=${props.state}`}`;

  return (
    <ConsoleShell
      thread
      reading={props.reading === true}
      backHref={listHref}
      backLabel="Back to pull requests"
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
          <span class="muted console-bar__repo">{props.repo.full_name}</span>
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
                {/* This list is drawn in the thread layout, whose row has no separate
                    slot for a tag, so the draft marker rides in the meta cell. */}
                <span class="crow-meta">
                  {/* The draft marker is the row's own state, so it stays outside the
                      byline and survives the narrow layout; the author and age do not. */}
                  {pull.draft ? <span class="pill pill--draft">Draft</span> : null}
                  <span class="crow-byline">
                    {pull.user?.login ?? "unknown"}
                    {" · "}
                    <CompactTime value={pull.updated_at} />
                  </span>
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
              <ReactionStrip
                summary={selected.reactions}
                action={`${base}/pull/${selected.number}/react`}
                next={props.href}
                viewer={props.viewer}
              />
            </div>

            {props.holds && props.holds.length > 0 ? (
              <div class="con__hold">
                <p>
                  <b>Changes requested</b> by{" "}
                  {props.holds.map((hold, index) => (
                    <>
                      {index > 0 ? " and " : ""}@{hold.login}
                    </>
                  ))}
                  . Merging waits for a new approval from{" "}
                  {props.holds.length === 1 ? "that reviewer" : "those reviewers"} or a dismissal.
                </p>
                {props.canDismiss
                  ? props.holds.map((hold) => (
                      <form
                        class="con__hold-dismiss"
                        method="post"
                        action={`${base}/pull/${selected.number}/reviews/${hold.id}/dismiss`}
                      >
                        <input type="hidden" name="next" value={props.href} />
                        <input
                          class="input"
                          name="message"
                          required
                          aria-label={`Why @${hold.login}'s review is dismissed`}
                          placeholder={`Why @${hold.login}'s hold is lifted`}
                        />
                        <button class="btn btn--sm" type="submit">
                          Dismiss review
                        </button>
                      </form>
                    ))
                  : null}
              </div>
            ) : null}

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
                capacities={props.capacities}
                note="A comment here is a review comment. Approving answers one open requirement (0030)."
              />
            ) : null}

            {/* What the record's own page put in its facts rail, at this pane's rhythm:
                label/value rows and one row of commands, never a card. */}
            <dl class="con__facts">
              {props.proposal ? (
                <div class="con__fact">
                  <dt>Proposal</dt>
                  <dd>
                    <a href={`/users/${props.proposal.owner}`}>@{props.proposal.owner}</a> owns{" "}
                    <code>{selected.head.ref}</code>
                    {" · "}
                    {props.proposal.draft ? "draft, asks nobody for review" : "ready for review"}
                  </dd>
                </div>
              ) : null}
              <div class="con__fact">
                <dt>Reviewers</dt>
                <dd class="cluster" style="gap: var(--s2)">
                  {(selected.requested_reviewers ?? []).length === 0 &&
                  (selected.requested_teams ?? []).length === 0 ? (
                    <span class="muted">none requested</span>
                  ) : null}
                  {(selected.requested_reviewers ?? []).map((reviewer) => (
                    <a href={`/users/${reviewer.login}`} class="person">
                      <Avatar login={reviewer.login} size={16} />
                      {reviewer.login}
                    </a>
                  ))}
                  {(selected.requested_teams ?? []).map((team) => (
                    <a href={team.html_url}>{team.name}</a>
                  ))}
                  {props.viewer && selected.state === "open" ? (
                    <details class="facts-picker">
                      <summary aria-label="Request reviewers" title="Request reviewers">
                        <Icon name="gear" size={14} />
                      </summary>
                      <form
                        class="facts-panel"
                        method="post"
                        action={`${base}/pull/${selected.number}/reviewers`}
                      >
                        <input type="hidden" name="next" value={props.href} />
                        <div class="facts-panel__list">
                          <label class="field">
                            <span class="field__label">People</span>
                            <input class="input" name="reviewers" placeholder="octocat, hubot" />
                          </label>
                          {(props.teams ?? []).length > 0 ? (
                            <label class="field">
                              <span class="field__label">Team</span>
                              <select class="select" name="team_reviewer">
                                <option value="">—</option>
                                {(props.teams ?? []).map((team) => (
                                  <option value={team.id}>{team.name}</option>
                                ))}
                              </select>
                            </label>
                          ) : null}
                        </div>
                        <div class="facts-panel__actions">
                          <button class="btn btn--sm btn--primary" type="submit">
                            Request review
                          </button>
                        </div>
                      </form>
                    </details>
                  ) : null}
                </dd>
              </div>
              {checks.length > 0 ? (
                <div class="con__fact">
                  <dt>Checks</dt>
                  <dd>
                    <ul class="stack stack--tight" style="list-style: none; margin: 0; padding: 0">
                      {checks.map((row) => (
                        <li class="cluster" style="gap: var(--s1)">
                          <span class="visually-hidden">{row.state}: </span>
                          <span
                            class={`state state--${
                              row.state === "success"
                                ? "open"
                                : row.state === "pending"
                                  ? "warn"
                                  : row.state === "neutral"
                                    ? "shut"
                                    : "fail"
                            } state__icon`}
                            aria-hidden="true"
                          >
                            <Icon
                              name={
                                row.state === "success"
                                  ? "check"
                                  : row.state === "pending"
                                    ? "circle-dot"
                                    : row.state === "neutral"
                                      ? "minus"
                                      : "x"
                              }
                              size={15}
                            />
                          </span>
                          {row.href ? (
                            <a href={row.href} rel="noopener noreferrer">
                              {row.name}
                            </a>
                          ) : (
                            <span>{row.name}</span>
                          )}
                          <span class="muted">{row.detail}</span>
                        </li>
                      ))}
                    </ul>
                  </dd>
                </div>
              ) : null}
              {/* A fact, not an action: the quiet button this replaces wrapped onto its
                  own line under the action buttons, where it read as a heading with
                  nothing beneath it, and the head printed the same numbers. */}
              <div class="con__fact">
                <dt>Files</dt>
                <dd>
                  {props.filesFailure ? (
                    <a href={`${base}/pull/${selected.number}/files`}>Files changed</a>
                  ) : (
                    <>
                      <a class="con__file-link" href={`${base}/pull/${selected.number}/files`}>
                        {selected.changed_files ?? 0}
                        {selected.changed_files === 1 ? " file changed" : " files changed"}
                        <Icon name="arrow-right" size={14} />
                      </a>
                      {" · "}
                      <b style="color: var(--open)">+{selected.additions ?? 0}</b>{" "}
                      <b style="color: var(--fail)">−{selected.deletions ?? 0}</b>
                    </>
                  )}
                </dd>
              </div>
              <div class="con__fact">
                <dt>Merge</dt>
                <dd>
                  {merged ? (
                    <>
                      Merged as <code>{selected.merge_commit_sha?.slice(0, 7) ?? "unknown"}</code>
                      {selected.merged_by ? ` by ${selected.merged_by.login}` : ""}.
                    </>
                  ) : selected.state !== "open" ? (
                    "This pull request is closed."
                  ) : !props.viewer ? (
                    <>
                      <a href="/login">Sign in</a> to merge.
                    </>
                  ) : props.mergeable === undefined ? (
                    "The merge gate could not be read."
                  ) : (
                    <span class={props.mergeable ? "merge-ready" : "merge-blocked"}>
                      {props.mergeMessage}
                    </span>
                  )}
                </dd>
              </div>
              {props.requirements && props.requirements.length > 0 ? (
                <div class="con__fact">
                  <dt>Requirements</dt>
                  <dd>
                    <MergeRequirements requirements={props.requirements} teams={props.teams} />
                  </dd>
                </div>
              ) : null}
              {props.queue ? (
                <div class="con__fact">
                  <dt>Queue</dt>
                  <dd>
                    {props.queue.state}
                    {props.queue.error ? ` · ${props.queue.error}` : ""}
                  </dd>
                </div>
              ) : null}
              <LinkedFact
                repo={props.repo.full_name}
                base={base}
                links={props.links}
                failure={props.linksFailure}
              />
            </dl>

            <div class="con__acts">
              {props.proposal?.canManage && selected.state === "open" ? (
                <form
                  method="post"
                  action={`/repos/${props.repo.full_name}/proposals/${selected.number}`}
                >
                  <input type="hidden" name="draft" value={props.proposal.draft ? "0" : "1"} />
                  <input type="hidden" name="next" value={props.href} />
                  <button class="btn btn--sm" type="submit">
                    {props.proposal.draft ? "Mark ready for review" : "Convert to draft"}
                  </button>
                </form>
              ) : null}
              {selected.state === "open" && props.viewer ? (
                props.queue ? (
                  props.queue.state === "queued" || props.queue.state === "failed" ? (
                    <form method="post" action={`${base}/pull/${selected.number}/dequeue`}>
                      <input type="hidden" name="next" value={props.href} />
                      <button class="btn btn--sm" type="submit">
                        Remove from queue
                      </button>
                    </form>
                  ) : null
                ) : (
                  <form method="post" action={`${base}/pull/${selected.number}/enqueue`}>
                    <input type="hidden" name="sha" value={selected.head.sha} />
                    <input type="hidden" name="next" value={props.href} />
                    <button class="btn btn--sm" type="submit" disabled={!props.mergeable}>
                      Add to merge queue
                    </button>
                  </form>
                )
              ) : null}
              {selected.state === "open" && props.viewer ? (
                <form method="post" action={`${base}/pull/${selected.number}/merge`}>
                  <input type="hidden" name="merge_method" value="squash" />
                  <input type="hidden" name="next" value={props.href} />
                  <button
                    class="btn btn--sm btn--primary"
                    type="submit"
                    disabled={props.mergeable !== true}
                  >
                    Squash and merge
                  </button>
                </form>
              ) : null}
              {selected.state === "open" && props.viewer ? (
                <form method="post" action={`${base}/pull/${selected.number}/state`}>
                  <input type="hidden" name="state" value="closed" />
                  <input type="hidden" name="next" value={props.href} />
                  <button class="btn btn--sm" type="submit">
                    Close pull request
                  </button>
                </form>
              ) : null}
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
          {/* One count in the foot, and it is the list's: see the issues console. */}
          <span>
            <b>{selected ? `#${selected.number}` : "none"}</b> selected
          </span>
          {props.recordsFailure ? (
            // Zero would be a claim about the world; the count was never read. A failed
            // read is not a filter, so it is not hidden with the extra below.
            <>
              <span class="sep">|</span>
              <span>the counts could not be read</span>
            </>
          ) : (
            <span class="console-foot__extra">
              <span class="sep">|</span>
              <span>
                Showing {visible.length} of {props.pulls.length} {props.state} pull requests
              </span>
              <span class="sep">|</span>
              <span>{props.repo.full_name}</span>
            </span>
          )}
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
          <p class="muted small" style="padding: 6px var(--s3); margin: 0">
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
          {/* The slot exists to warn that nothing will save. With write access there is
              nothing to warn about — and "changes commit here" was a note left in the mock,
              not a sentence. */}
          {props.canWrite ? null : (
            <div class="cluster">
              <span>read-only console</span>
            </div>
          )}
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
  // The masthead already names the repository, one row above; repeating it here said
  // nothing about where in the repository you are. The bar is the path, the way the blob
  // console's bar is the file.
  const title = props.path ? `${props.path}/` : "/";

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
          <h1
            class="mono"
            style="font-size: 14.5px; font-weight: 600"
            aria-label={props.path ? `Directory ${props.path}` : "Repository root"}
          >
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
          {/* The slot exists to warn that nothing will save. With write access there is
              nothing to warn about — and "changes commit here" was a note left in the mock,
              not a sentence. */}
          {props.canWrite ? null : (
            <div class="cluster">
              <span>read-only console</span>
            </div>
          )}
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
  /** 0086. Present only when the commit carries a signature; absent is "unsigned". */
  signature?: { verified: boolean; login?: string | null };
}

const firstLine = (message: string) => message.split("\n")[0] ?? "";

/**
 * A signature, as a badge (0086).
 *
 * Three states, and the third has no badge: verified names the account whose key signed it,
 * a signature that did not verify says so, and an unsigned commit says nothing at all —
 * most commits are unsigned and a badge on all of them would be noise.
 */
function SignatureBadge(props: { signature?: { verified: boolean; login?: string | null } }) {
  if (!props.signature) return null;
  if (props.signature.verified) {
    return (
      <span
        class="pill pill--open"
        title={
          props.signature.login
            ? `Signed by @${props.signature.login}`
            : "Signed with a key registered on an account here"
        }
      >
        <Icon name="shield" size={13} />
        Verified
      </span>
    );
  }
  return (
    <span class="pill pill--fail" title="The signature does not verify against a key on file">
      Unverified
    </span>
  );
}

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
              <SignatureBadge signature={commit.signature} />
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
  signature?: { verified: boolean; login?: string | null };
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
              <RelativeTime value={props.date} /> <SignatureBadge signature={props.signature} />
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
 * Markdown is the format with a writing surface (toolbar, Write/Preview). A source file
 * gets the plain textarea: the toolbar's buttons insert Markdown syntax, which is not what
 * a `.ts` file wants.
 */
function isMarkdownPath(path: string): boolean {
  return /\.(md|markdown|mdown|mkd)$/i.test(path);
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
          {isMarkdownPath(props.path) ? (
            // Markdown is the one format with a writing surface: the framework's editor
            // brings the formatting bar and Write/Preview, previewed by the same server
            // function that renders comments. Everything else is text, and a bold button
            // over a `.ts` file is a tool that cannot do what it says.
            <MarkdownEditor
              id="file-content"
              name="content"
              label={`Contents of ${props.path}`}
              value={props.text}
              rows={20}
            />
          ) : (
            <textarea
              class="editor__text"
              name="content"
              spellcheck={false}
              aria-label={`Contents of ${props.path}`}
            >
              {props.text}
            </textarea>
          )}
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
