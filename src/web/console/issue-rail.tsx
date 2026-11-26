import { Icon } from "../icons";
import { Avatar, type IssueSummary } from "../pages";
import { PaneState, type PaneFailure } from "../panes";
import { issueListHref } from "./issue-href";
import { countBy, railLabels, tallyLabels } from "./state";
import type { ConsoleView } from "./views-data";

/** The issues console's rail: the state links, then the label tallies and the reporters. */
export function IssueRail(props: {
  base: string;
  state: string;
  counts: { open: number; closed: number };
  label?: string;
  assignee?: string;
  milestone?: string;
  sort?: string;
  /** The view the reader is in: a filter click narrows in place, it does not leave (0097). */
  view?: ConsoleView;
  recordsFailure?: PaneFailure;
  href: string;
  issues: IssueSummary[];
}) {
  const base = props.base;
  const counts = props.counts;
  const labelTallies = tallyLabels(props.issues);
  const rail = railLabels(labelTallies);
  const people = countBy(props.issues, (issue) => issue.user?.login);
  return (
    <>
      <div class="rail-section">
        <p class="rail-title">State</p>
        <a
          class="rail-link"
          href={issueListHref({ ...props, state: "open" })}
          aria-current={props.state === "open" ? "page" : undefined}
        >
          <Icon name="open" size={15} />
          Open
          {props.recordsFailure ? null : <span class="n">{counts.open}</span>}
        </a>
        <a
          class="rail-link"
          href={issueListHref({ ...props, state: "closed" })}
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
                  href={issueListHref({ ...props, label: row.name })}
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
                      href={issueListHref({ ...props, label: row.name })}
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
  );
}
