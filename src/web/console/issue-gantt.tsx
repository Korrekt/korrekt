import { Icon } from "../icons";
import { PaneState } from "../panes";
import { issueHref } from "./issue-href";
import { stateGlyph } from "./state";
import type { IssueViewProps } from "./issue-views";
import { ViewHead } from "./issue-views";
import {
  formatDay,
  formatLongDay,
  ganttGroups,
  ganttMark,
  ganttScale,
  ganttWindow,
  todayPercent,
} from "./views-data";

/**
 * The Gantt: a date axis, grouped by milestone (0097). A milestone is a record with a
 * title, a due date and an order the store answers; an assignee is a list, so grouping by
 * one would draw an issue twice or choose an assignee the reader did not.
 *
 * Every row in the list appears, dated or not. A bar runs from `start_on` to `due_on`
 * inclusive, a due date alone is a point — a bar would draw a beginning the record does
 * not have — and an undated issue keeps its row with an empty track.
 */
export function GanttView(props: IssueViewProps) {
  const window = ganttWindow(props.issues, props.today);
  const today = formatLongDay(props.today);
  const head = (title: string) => (
    <ViewHead
      kind="Gantt · start to due, by milestone"
      title={title}
      aside={<span class="muted">Today · {today}</span>}
    />
  );

  if (props.recordsFailure) {
    return (
      <section class="view" id="view-gantt">
        {head("Gantt")}
        <PaneState
          what="The records could not be read."
          failure={props.recordsFailure}
          retry={props.href}
        />
      </section>
    );
  }

  if (!window) {
    return (
      <section class="view" id="view-gantt">
        {head("No dated issues")}
        <p class="view__note">
          No issue in this list has a date, so there is no timeline to draw. A start and a due date
          are fields on the issue; the Backlog is where work without a start is read.
        </p>
      </section>
    );
  }

  const scale = ganttScale(window.days);
  const todayPct = todayPercent(window);
  const groups = ganttGroups(props.issues);
  const span = `${formatLongDay(window.start)} – ${formatLongDay(window.end)}`;

  return (
    <section class="view" id="view-gantt">
      {head(span)}
      <div class="gantt-scroll">
        <div
          class="gantt"
          style={`--days: ${window.days.length};${todayPct === null ? "" : ` --today: ${todayPct}%;`}`}
        >
          <div class="gantt__scale">
            <div class="gantt__scale-label">Milestone / issue</div>
            <div
              class="gantt__timeline"
              style={`grid-template-columns: repeat(${window.days.length}, minmax(0, 1fr))`}
            >
              {scale.months.map((month) => (
                <span class="gantt__month" style={`grid-column: ${month.from} / ${month.to + 1}`}>
                  {month.label}
                </span>
              ))}
              {scale.ticks.map((tick) => (
                <span class="gantt__tick" style={`grid-column: ${tick.column}`}>
                  {tick.label}
                </span>
              ))}
              <span class="visually-hidden">Today is {today}.</span>
            </div>
          </div>
          {groups.map((group) => {
            const closed = group.rows.filter((issue) => issue.state === "closed").length;
            return (
              <>
                <div class="gantt__group">
                  <span class="gantt__group-name">{group.title}</span>
                  <span class="pill pill--plain">
                    {group.dueOn ? `due ${formatDay(group.dueOn)}` : "no milestone date"}
                  </span>
                  <span class="muted">
                    {group.rows.length - closed} open · {closed} closed
                  </span>
                </div>
                {group.rows.map((issue) => {
                  const glyph = stateGlyph(issue.state);
                  const mark = ganttMark(issue, window);
                  const shut = issue.state === "closed";
                  const label = mark
                    ? mark.kind === "bar"
                      ? `${formatDay(issue.start_on)}–${formatDay(issue.due_on)}`
                      : `due ${formatDay(issue.due_on)}`
                    : "no date";
                  return (
                    <div class="gantt__row">
                      <div class="gantt__task">
                        <span class={glyph.class} aria-label={glyph.label}>
                          <Icon name={glyph.name} size={15} />
                        </span>
                        <span class="num">#{issue.number}</span>
                        <a
                          class="gantt__task-title"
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
                          title={`#${issue.number} ${issue.title} · ${label}`}
                        >
                          {issue.title}
                        </a>
                      </div>
                      <div class="gantt__track">
                        {mark?.kind === "bar" ? (
                          <span
                            class={shut ? "gantt__bar gantt__bar--shut" : "gantt__bar"}
                            style={`left: ${mark.left}%; width: ${mark.width}%`}
                            title={`#${issue.number} ${label}`}
                          >
                            {mark.days} {mark.days === 1 ? "day" : "days"}
                          </span>
                        ) : mark?.kind === "point" ? (
                          <span
                            class={shut ? "gantt__point gantt__point--shut" : "gantt__point"}
                            style={`left: ${mark.left}%`}
                            title={`#${issue.number} ${label}`}
                            aria-hidden="true"
                          />
                        ) : null}
                      </div>
                    </div>
                  );
                })}
              </>
            );
          })}
        </div>
      </div>
    </section>
  );
}
