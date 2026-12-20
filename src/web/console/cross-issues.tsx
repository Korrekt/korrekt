import type { IssueSummary, RepoSummary } from "../pages";
import { PaneState, type PaneFailure } from "../panes";
import type { AttachmentRow } from "./attachments";
import { CrossIssueRail, type ScopeCount } from "./cross-issue-rail";
import type { DependencyRow } from "./dependency";
import { boardPane } from "./issue-board-view";
import { issueHref, issueListHref } from "./issue-href";
import { IssueRecord } from "./issue-record";
import { IssueView } from "./issue-views";
import type { LinkedRecord } from "./linked";
import { ConsoleShell } from "./shell";
import { paletteRecord } from "./state";
import type { ThreadComment } from "./thread";
import type { ConsoleView } from "./views-data";

/**
 * The console over every repository the reader can read (0112).
 *
 * It is the repository console's own shell, list, views and record pane; what differs is
 * that the list comes from more than one repository, so a row names its own and the
 * selection names the row (`?selected=owner/name#12`).
 *
 * The arrangements it offers are the caller's list, not a rule here: a page draws the views
 * it was built for, and the switcher draws what it was given.
 */

/** One arrangement the switcher offers: the view's value and the word on its segment. */
export interface ConsoleViewLink {
  id: ConsoleView;
  label: string;
}
export function CrossIssueConsolePage(props: {
  viewer: string | null;
  /** The rows the state filter keeps, in the order the query asked for. */
  issues: IssueSummary[];
  /** The same rows with the state clause removed: what the rail counts (0097). */
  facetIssues: IssueSummary[];
  counts: { open: number; closed: number };
  /** The reader's query, which every link on the page carries. */
  raw: string;
  /** The arrangements this page offers, in the order the switcher draws them. */
  views: ConsoleViewLink[];
  view: ConsoleView;
  limit: number;
  moreHref?: string;
  reading?: boolean;
  selected: (IssueSummary & { body?: string; created_at?: string }) | null;
  /** The selected record's own repository document, read through the API like its record. */
  selectedRepo?: RepoSummary & { full_name: string; default_branch: string };
  canWrite?: boolean;
  comments?: ThreadComment[];
  commentsFailure?: PaneFailure;
  labels?: Array<{ name: string; color: string }>;
  assignees?: Array<{ login: string }>;
  links?: LinkedRecord[];
  linksFailure?: PaneFailure;
  dependencies?: { blocked_by: DependencyRow[]; blocking: DependencyRow[] };
  attachments?: AttachmentRow[];
  /** This page's own address, so a failed pane retries exactly the read that failed. */
  href: string;
  recordsFailure?: PaneFailure;
  recordFailure?: PaneFailure;
  /** The repositories and topics the rail lists, counted over `facetIssues`. */
  repos: ScopeCount[];
  topics: ScopeCount[];
  mine: { assigned: number; created: number; mentioned: number };
  /** How many repositories were read, and whether that was the cap. */
  read: { repositories: number; capped: boolean };
  /** `repo` groups the wall into one lane per repository (0114). */
  grouped?: boolean;
  /** The wall's rows: the filter's kept rows, both states — `Done` is a column (0114). */
  boardRows?: IssueSummary[];
  /** The repositories the reader may write, and the stored card order in them (0112, 0113). */
  writable?: Set<string>;
  boardPositions?: Map<string, number>;
  /** The injected clock's date (ISO), for the Gantt's today line. */
  today: string;
}) {
  // `state` is the repository console's narrowing and this page does not use it: the state
  // is a clause in `q` like every other filter, so a link adds no second parameter.
  const common = {
    list: "/issues",
    state: "open",
    q: props.raw,
    view: props.view,
    ...(props.grouped ? { group: "repo" } : {}),
  };
  const visible = props.issues.slice(0, props.limit);
  const readCount = props.read.repositories;
  const selected = props.selected;
  // The pane's own repository, from the document the record was read with: the selected
  // record may be the API's, which does not carry its repository in the body.
  const base = props.selectedRepo ? `/${props.selectedRepo.full_name}` : "";
  // The foot names the record the way a row does, so a selection read from a page of two
  // repositories is never a bare number.
  const selectedName = selected?.repo
    ? `${selected.repo}#${selected.number}`
    : selected
      ? `#${selected.number}`
      : "none";
  // A card selects its record, exactly as a row does; a drop still moves it (0114).
  const board =
    props.view === "board" && props.boardRows
      ? boardPane({
          rows: props.boardRows,
          viewer: props.viewer,
          href: (row) =>
            issueHref({
              ...common,
              number: row.number,
              ...(row.repo ? { selected: `${row.repo}#${row.number}` } : {}),
            }),
          writable: (row) => props.writable?.has(row.repo ?? "") === true,
          position: (row) => props.boardPositions?.get(`${row.repo}#${row.number}`),
          grouped: props.grouped === true,
          returnTo: props.href,
          canWrite: props.writable !== undefined && props.writable.size > 0,
          ...(selected ? { selected } : {}),
        })
      : undefined;
  const count = props.recordsFailure
    ? ""
    : ` · ${props.issues.length} ${props.issues.length === 1 ? "record" : "records"} across ${readCount}` +
      (readCount === 1 ? " repository" : " repositories");

  return (
    // No change feed here: a watermark is a repository's revision (0098), and this page
    // spans them, so there is no one revision a reload could be out of date with.
    <ConsoleShell
      views
      reading={props.reading === true}
      wideRecords={props.view === "board" && props.reading !== true}
      backHref={issueListHref(common)}
      backLabel="Back to issues"
      rail={
        <CrossIssueRail
          href={props.href}
          raw={props.raw}
          view={props.view}
          issues={props.facetIssues}
          group={props.grouped ? "repo" : undefined}
          repos={props.repos}
          topics={props.topics}
          mine={props.mine}
          counts={props.counts}
          recordsFailure={props.recordsFailure}
        />
      }
      bar={
        <>
          <h1>
            Issues
            {props.recordsFailure ? null : (
              <span class="muted num">{props.counts.open + props.counts.closed}</span>
            )}
          </h1>
          {/* The masthead no longer names one repository, so the bar says what the scope is
          in the words the decision uses. */}
          <span class="muted console-bar__repo">every repository you can read</span>
        </>
      }
      viewSwitch={
        <>
          {/* No script: one link per arrangement, and the address is the state (0097). */}
          <div class="seg" role="group" aria-label="View">
            {props.views.map((offered) => (
              <a
                data-view={offered.id}
                href={issueListHref({ ...common, view: offered.id })}
                aria-current={props.view === offered.id ? "page" : undefined}
              >
                {offered.label}
              </a>
            ))}
          </div>
          {props.view === "board" ? (
            // The wall's one arrangement lives with the switcher, not in a header of its
            // own: filters are the rail's, arrangements are the bar's (0114).
            <a
              class="btn btn--sm"
              href={issueListHref({ ...common, group: props.grouped ? undefined : "repo" })}
              aria-current={props.grouped ? "page" : undefined}
              data-group-by-repository
            >
              Group by repository
            </a>
          ) : null}
          <span class="view-switch__where">
            {props.raw.trim() ? <code>{props.raw.trim()}</code> : "Everything"}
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
          counts={props.counts}
          recordsFailure={props.recordsFailure}
          href={props.href}
          today={props.today}
          {...(board ? { board } : {})}
        />
      }
      side={
        props.recordFailure ? (
          <PaneState
            what="The record could not be read."
            failure={props.recordFailure}
            retry={props.href}
          />
        ) : selected && props.selectedRepo ? (
          <IssueRecord
            repo={props.selectedRepo}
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
            recordLabel={`${props.selectedRepo.full_name}#${selected.number}`}
            selected={selected}
          />
        ) : (
          <PaneState
            what="No record is selected."
            hint="Pick a row to read it here, and to comment, close or relabel it."
          />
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
                    ...common,
                    number: issue.number,
                    ...(issue.repo ? { selected: `${issue.repo}#${issue.number}` } : {}),
                  }),
                  number: issue.number,
                  title: issue.title,
                  state: issue.state,
                  ...(issue.repo ? { prefix: `${issue.repo}` } : {}),
                }),
              ),
            }
      }
      foot={
        <>
          <span>
            <b>{selectedName}</b> selected
          </span>
          {props.recordsFailure ? (
            <>
              <span class="sep">|</span>
              <span>the counts could not be read</span>
            </>
          ) : (
            <span class="console-foot__extra">
              <span class="sep">|</span>
              <span>
                Showing {visible.length} of {props.issues.length}
              </span>
              <span class="sep">|</span>
              {/* The cap is stated, not implied: the page reads one API page of
              repositories, and a reader whose forge holds more is told so here. */}
              <span>
                {props.read.capped ? "first " : ""}
                {readCount} {readCount === 1 ? "repository" : "repositories"} read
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
                <span>click a record to preview</span>
              )}
            </div>
          )}
        </>
      }
    />
  );
}
