import type { Child } from "hono/jsx";

import { Icon } from "../icons";
import { Empty, type IssueSummary } from "../pages";
import { PaneState, type PaneFailure } from "../panes";
import { BoardView } from "./issue-board-view";
import { issueHref } from "./issue-href";
import { IssueList } from "./issue-list";
import { GanttView } from "./issue-gantt";
import { stateGlyph } from "./state";
import { backlogRows, formatDay, priorityPill, type ConsoleView } from "./views-data";

/**
 * One projection of the issue list (0097). The views share the console's rail, bar, record
 * pane and foot, so each one is only the middle column's content: a head that says what
 * the arrangement is, and the rows it arranged.
 */
export interface IssueViewProps {
  /** The repository's console; absent on the page that spans repositories (0112). */
  base?: string;
  /** The page the list lives on, when it is not a repository's issues console (0112). */
  list?: string;
  state: string;
  label?: string;
  assignee?: string;
  milestone?: string;
  sort?: string;
  view: ConsoleView;
  issues: IssueSummary[];
  /** The slice the list console is showing; the other views draw every row they project. */
  visible: IssueSummary[];
  selected: IssueSummary | null;
  counts: { open: number; closed: number };
  recordsFailure?: PaneFailure;
  href: string;
  /** The injected clock's date (ISO): the Gantt's today line and no other clock read. */
  today: string;
  /** The board is drawn from every row the page holds, closed ones included (0114). */
  boardIssues?: IssueSummary[];
  /** The card row's stored order, when the repository's board has one (0113). */
  positions?: Map<number, number>;
  /** The reader may move a card between columns; without it the board is a drawing. */
  canWrite?: boolean;
  viewer?: string | null;
}

/** The head every view carries: what it is, what it projects, and its own aside. */
export function ViewHead(props: { kind: string; title: string; aside?: Child }) {
  return (
    <div class="view__head">
      <div>
        <p class="view__kind">{props.kind}</p>
        <h2 class="view__title">{props.title}</h2>
      </div>
      {props.aside ? <div class="cluster">{props.aside}</div> : null}
    </div>
  );
}

/** Today's list, unchanged: the rows, the filters and the selection. */
function IssuesView(props: IssueViewProps) {
  const title = props.recordsFailure
    ? "Issues"
    : `${props.counts.open} open · ${props.counts.closed} closed`;
  return (
    <section class="view" id="view-issues">
      <ViewHead
        kind="Issues · the console's list"
        title={title}
        aside={props.recordsFailure ? undefined : <span class="muted">Recently updated first</span>}
      />
      <IssueList
        base={props.base}
        list={props.list}
        state={props.state}
        label={props.label}
        assignee={props.assignee}
        milestone={props.milestone}
        sort={props.sort}
        view="issues"
        issues={props.issues}
        visible={props.visible}
        selected={props.selected}
        recordsFailure={props.recordsFailure}
        href={props.href}
      />
    </section>
  );
}

/**
 * The backlog: the issues with no milestone and no start, in the order 0097 decided.
 * "Place in milestone" is the issue's existing edit form, linked — this view invents no
 * write, and a due date alone keeps its row because a deadline is not a plan.
 */
function BacklogView(props: IssueViewProps) {
  const rows = backlogRows(props.issues);
  return (
    <section class="view" id="view-backlog">
      <ViewHead
        kind="Backlog · not in a milestone and not started"
        title={`${rows.length} ${rows.length === 1 ? "issue" : "issues"}`}
        aside={
          props.recordsFailure ? undefined : (
            <span class="muted">Ordered by priority, then due date, then number</span>
          )
        }
      />
      <p class="view__note">
        A due date without a start is still unplaced: it keeps its deadline and its place here.
        Placing an issue in a milestone is the existing write on the issue, one at a time.
      </p>
      {props.recordsFailure ? (
        <PaneState
          what="The records could not be read."
          failure={props.recordsFailure}
          retry={props.href}
        />
      ) : rows.length === 0 ? (
        <Empty>Nothing is unplaced: every issue here has a milestone or a start.</Empty>
      ) : (
        <div class="backlog-scroll">
          <div class="vrow vrow--head">
            <span />
            <span />
            <span style="grid-column: 3 / 5">Issue</span>
            <span>Priority</span>
            <span>Due</span>
            <span />
          </div>
          {rows.map((issue, index) => {
            const glyph = stateGlyph(issue.state);
            const pill = priorityPill(issue.priority);
            return (
              <div class="vrow">
                <span class="vrow__pos">{index + 1}</span>
                <span class={glyph.class} aria-label={glyph.label}>
                  <Icon name={glyph.name} size={18} />
                </span>
                <span class="vrow__num">#{issue.number}</span>
                <a
                  class="vrow__title"
                  href={issueHref({
                    base: props.base,
                    list: props.list,
                    selected: issue.repo ? `${issue.repo}#${issue.number}` : undefined,
                    state: props.state,
                    label: props.label,
                    assignee: props.assignee,
                    milestone: props.milestone,
                    sort: props.sort,
                    view: props.view,
                    number: issue.number,
                  })}
                  title={`#${issue.number} ${issue.title}`}
                >
                  {issue.title}
                </a>
                {pill ? (
                  <span class={pill}>{issue.priority}</span>
                ) : (
                  <span class="muted">No priority</span>
                )}
                <span class="vrow__due">{formatDay(issue.due_on) ?? "No date"}</span>
                <a
                  class="btn btn--sm"
                  href={`${issue.repo ? `/${issue.repo}` : props.base}/issues/${issue.number}/edit`}
                  aria-label={`Place #${issue.number} in a milestone`}
                >
                  Place in milestone
                </a>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

/** The arrangement the `?view=` names, with the list as the default. */
export function IssueView(props: IssueViewProps) {
  if (props.view === "board") return <BoardView {...props} />;
  if (props.view === "backlog") return <BacklogView {...props} />;
  if (props.view === "gantt") return <GanttView {...props} />;
  return <IssuesView {...props} />;
}
