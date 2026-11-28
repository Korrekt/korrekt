import type { IssueSummary, RepoSummary } from "../pages";
import { PaneState, type PaneFailure } from "../panes";
import type { AttachmentRow } from "./attachments";
import type { DependencyRow } from "./dependency";
import { issueHref, issueListHref } from "./issue-href";
import { IssueRail } from "./issue-rail";
import { IssueView } from "./issue-views";
import { IssueRecord } from "./issue-record";
import type { LinkedRecord } from "./linked";
import { ConsoleShell } from "./shell";
import { paletteRecord } from "./state";
import type { ThreadComment } from "./thread";
import type { ConsoleView } from "./views-data";

/**
 * The switcher's order and words (0097). `issues` is the default arrangement, so it is the
 * one an address without `view=` draws.
 */
const SWITCH: Array<[ConsoleView, string]> = [
  ["board", "Board"],
  ["backlog", "Backlog"],
  ["issues", "Issues"],
  ["gantt", "Gantt"],
];

export function IssueConsolePage(props: {
  repo: RepoSummary & { full_name: string; default_branch: string };
  issues: IssueSummary[];
  state: string;
  label?: string;
  assignee?: string;
  /** The rail's milestone filter and the list's sort, kept in every link a view draws. */
  milestone?: string;
  sort?: string;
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
  /** Files attached to the selected issue (0095); the list rows carry none. */
  attachments?: AttachmentRow[];
  /**
   * The revision this page was drawn from, so the shell can tell a reader their page is
   * stale without a second read (0096). Absent when it could not be read.
   */
  watermark?: string;
  /** Which of the four arrangements of this list the address names (0097). */
  view: ConsoleView;
  /** Every row the page holds, closed included: the board draws seven columns (0114). */
  boardIssues?: IssueSummary[];
  /** The card rows' stored order on this repository's board, when one exists (0113). */
  positions?: Map<number, number>;
  /** The injected clock's date (ISO), for the Gantt's today line. */
  today: string;
}) {
  const base = `/${props.repo.full_name}`;
  const counts = props.counts;
  const visible = props.issues.slice(0, props.limit);
  const common = {
    base,
    state: props.state,
    label: props.label,
    assignee: props.assignee,
    milestone: props.milestone,
    sort: props.sort,
  };
  const listHref = issueListHref({ ...common, view: props.view });
  const selected = props.selected;
  // The one sentence that says what the projection is: the filter set, then the count.
  // A failed read has no count to stand behind, so it names the filters alone.
  const stateWord = props.state === "closed" ? "Closed" : "Open";
  const milestoneWord = props.milestone ? `milestone ${props.milestone}` : "all milestones";
  const count = props.recordsFailure
    ? ""
    : ` · ${props.issues.length} ${props.issues.length === 1 ? "record" : "records"}`;

  return (
    <ConsoleShell
      views
      board={props.view === "board"}
      reading={props.reading === true}
      backHref={listHref}
      backLabel="Back to issues"
      live={props.watermark ? { href: `${base}/live`, at: props.watermark } : undefined}
      rail={
        <IssueRail
          base={base}
          state={props.state}
          counts={counts}
          label={props.label}
          assignee={props.assignee}
          milestone={props.milestone}
          sort={props.sort}
          view={props.view}
          recordsFailure={props.recordsFailure}
          href={props.href}
          issues={props.issues}
        />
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
      viewSwitch={
        <>
          {/* No script: four links, and the address is the state (0097). */}
          <div class="seg" role="group" aria-label="View">
            {SWITCH.map(([value, label]) => (
              <a
                data-view={value}
                href={issueListHref({ ...common, view: value })}
                aria-current={props.view === value ? "page" : undefined}
              >
                {label}
              </a>
            ))}
          </div>
          <span class="view-switch__where">
            {stateWord} · {milestoneWord}
            {count}
          </span>
        </>
      }
      list={
        <IssueView
          {...common}
          view={props.view}
          issues={props.issues}
          visible={visible}
          selected={selected}
          counts={counts}
          recordsFailure={props.recordsFailure}
          href={props.href}
          today={props.today}
          {...(props.boardIssues ? { boardIssues: props.boardIssues } : {})}
          {...(props.positions ? { positions: props.positions } : {})}
          canWrite={props.canWrite === true}
          viewer={props.viewer}
        />
      }
      side={
        props.recordFailure ? (
          <PaneState
            what="The record could not be read."
            failure={props.recordFailure}
            retry={props.href}
          />
        ) : selected ? (
          <IssueRecord
            repo={props.repo}
            base={base}
            href={props.href}
            viewer={props.viewer}
            canWrite={props.canWrite}
            comments={props.comments}
            commentsFailure={props.commentsFailure}
            labels={props.labels}
            assignees={props.assignees}
            links={props.links}
            linksFailure={props.linksFailure}
            dependencies={props.dependencies}
            attachments={props.attachments}
            selected={selected}
          />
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
                  href: issueHref({ ...common, view: props.view, number: issue.number }),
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
              {props.view === "board" ? (
                // A board has no rows to load more of and nothing to preview: every card
                // it draws is already on the wall (0114).
                <span>
                  {counts.open} open · {counts.closed} closed
                </span>
              ) : props.moreHref ? (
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
