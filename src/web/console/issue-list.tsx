import { Icon } from "../icons";
import { CompactTime, Empty, LabelChip, type IssueSummary } from "../pages";
import { PaneState, type PaneFailure } from "../panes";
import { issueHref } from "./issue-href";
import { stateGlyph } from "./state";
import type { ConsoleView } from "./views-data";

/** One row per issue: the state it is in, its number, its labels and its last word. */
export function IssueList(props: {
  base: string;
  state: string;
  label?: string;
  assignee?: string;
  milestone?: string;
  sort?: string;
  /** The view the reader is in, so a row opens the record without leaving it (0097). */
  view?: ConsoleView;
  issues: IssueSummary[];
  visible: IssueSummary[];
  selected: IssueSummary | null;
  recordsFailure?: PaneFailure;
  href: string;
}) {
  const base = props.base;
  const selected = props.selected;
  const visible = props.visible;
  return props.recordsFailure ? (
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
            milestone: props.milestone,
            sort: props.sort,
            view: props.view,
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
  );
}
