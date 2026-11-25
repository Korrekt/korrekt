import { Icon } from "../icons";
import { Avatar } from "../pages";
import { PaneState, type PaneFailure } from "../panes";
import { countBy } from "./state";
import type { PullRow } from "./pull";

/** The pulls console's rail: the state links, then one row per author. */
export function PullRail(props: {
  base: string;
  state: string;
  counts: { open: number; closed: number };
  recordsFailure?: PaneFailure;
  href: string;
  pulls: PullRow[];
}) {
  const base = props.base;
  const counts = props.counts;
  const authors = countBy(props.pulls, (pull) => pull.user?.login);
  return (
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
  );
}
