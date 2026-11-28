import type { Child } from "hono/jsx";

import { Icon, type IconName } from "../icons";
import { Avatar, type IssueSummary } from "../pages";
import { PaneState, type PaneFailure } from "../panes";
import { issueListHref } from "./issue-href";
import { hasFacet, setFacet, setState, stateOf, toggleFacet } from "./scope-query";
import { countBy, railLabels, tallyLabels } from "./state";
import type { ConsoleView } from "./views-data";

/**
 * The rail of the console that spans repositories (0112).
 *
 * Every row edits the reader's own query, so there is one filter language here rather than
 * a rail of parameters beside a search box that speaks the dialect. The counts are of the
 * rows the page read, the way the repository rail counts its own list: a link never
 * promises more than it would show.
 */

/** The rail is a map, not the whole world: both lists are capped, and the box names the rest. */
const SCOPE_LIMIT = 12;
const TOPIC_LIMIT = 8;

export interface ScopeCount {
  key: string;
  count: number;
}

function RailRow(props: {
  href: string;
  label: Child;
  current?: boolean;
  glyph?: IconName;
  avatar?: string;
  color?: string;
  count?: number;
  title?: string;
  scoped?: boolean;
}) {
  return (
    <a
      class={props.scoped ? "rail-link rail-link--scoped" : "rail-link"}
      href={props.href}
      aria-current={props.current ? "page" : undefined}
      title={props.title}
    >
      {props.avatar ? (
        <Avatar login={props.avatar} size={20} />
      ) : props.color ? (
        <span class="dot" style={`background:#${props.color}`} aria-hidden="true" />
      ) : props.glyph ? (
        <Icon name={props.glyph} size={15} />
      ) : null}
      {props.label}
      {props.count === undefined ? null : <span class="n">{props.count}</span>}
    </a>
  );
}

export function CrossIssueRail(props: {
  href: string;
  /** The reader's query, as typed. Every link is this with one clause edited. */
  raw: string;
  view: ConsoleView;
  /** The wall's grouping, so a filter click does not silently lose it (0114). */
  group?: string;
  /** The rows with the state clause removed, so a facet tally is not one state's tally. */
  issues: IssueSummary[];
  repos: ScopeCount[];
  topics: ScopeCount[];
  /** What the three personal qualifiers would show, if the reader clicked one. */
  mine: { assigned: number; created: number; mentioned: number };
  counts: { open: number; closed: number };
  recordsFailure?: PaneFailure;
}) {
  const list = (raw: string) =>
    issueListHref({
      list: "/issues",
      state: "open",
      q: raw,
      view: props.view,
      ...(props.group ? { group: props.group } : {}),
    });
  const state = stateOf(props.raw);
  const labels = railLabels(tallyLabels(props.issues));
  const milestones = countBy(props.issues, (issue) => issue.milestone?.title);
  const people = assigneeCounts(props.issues);
  /** A facet as a linked row: set it when it is not set, clear it when it is. */
  const facet = (
    qualifier: Parameters<typeof setFacet>[1],
    value: string,
    extra: { glyph?: IconName; label?: Child; count?: number; avatar?: string },
  ) => {
    const on = hasFacet(props.raw, qualifier, value);
    const additive = qualifier === "label";
    const raw = additive
      ? toggleFacet(props.raw, qualifier, value, !on)
      : setFacet(props.raw, qualifier, on ? undefined : value);
    return <RailRow href={list(raw)} current={on} {...extra} label={extra.label ?? value} />;
  };

  return (
    <>
      {/* The box and the rail's rows write the same query, so a filter clicked and a
      qualifier typed cannot mean two things (0112). */}
      <form class="rail-section" method="get" action="/issues" role="search">
        <label class="field">
          <span class="field__label">Filter issues</span>
          <input
            class="input"
            type="search"
            name="q"
            value={props.raw}
            placeholder="label:bug assignee:@me"
          />
        </label>
        {props.view !== "issues" ? <input type="hidden" name="view" value={props.view} /> : null}
        {props.group ? <input type="hidden" name="group" value={props.group} /> : null}
        <div class="cluster">
          <button class="btn btn--sm" type="submit">
            Filter
          </button>
        </div>
      </form>

      {props.repos.length > 0 ? (
        <div class="rail-section">
          <p class="rail-title">Repository</p>
          {props.repos
            .slice(0, SCOPE_LIMIT)
            .map((repo) => facet("repo", repo.key, { glyph: "repo", count: repo.count }))}
          {/* A repository the cap left out is still one clause away: `repo:owner/name` is
          what the row would have written, and the box is right above. */}
          {props.repos.length > SCOPE_LIMIT ? (
            <p class="rail-scope">
              {props.repos.length - SCOPE_LIMIT} more — type <code>repo:</code>
            </p>
          ) : null}
          {props.topics.slice(0, TOPIC_LIMIT).map((topic) =>
            facet("topic", topic.key, {
              label: (
                <>
                  <span class="visually-hidden">topic:</span>
                  {topic.key}
                </>
              ),
              count: topic.count,
              glyph: "tag",
            }),
          )}
        </div>
      ) : null}

      <div class="rail-section">
        <p class="rail-title">State</p>
        <RailRow
          href={list(setState(props.raw, "open"))}
          current={state === "open"}
          glyph="open"
          label="Open"
          count={props.counts.open}
        />
        <RailRow
          href={list(setState(props.raw, "closed"))}
          current={state === "closed"}
          glyph="shut"
          label="Closed"
          count={props.counts.closed}
        />
        <RailRow
          href={list(setState(props.raw, "all"))}
          current={state === "all"}
          glyph="history"
          label="Any state"
        />
      </div>

      {props.recordsFailure ? (
        // The tallies come from the same read as the list; without it the rail would print
        // zeroes it cannot stand behind. The state rows above still navigate.
        <PaneState
          what="The filters could not be counted."
          failure={props.recordsFailure}
          retry={props.href}
        />
      ) : (
        <>
          {/* What the dashboard's three tabs selected, as qualifiers the dialect already
          has: one way to say "mine", not a tab bar beside a query language (0112). */}
          <div class="rail-section">
            <p class="rail-title">Mine</p>
            {facet("assignee", "@me", {
              glyph: "user",
              label: "Assigned to me",
              count: props.mine.assigned,
            })}
            {facet("author", "@me", {
              glyph: "pencil",
              label: "I opened",
              count: props.mine.created,
            })}
            {facet("mentions", "@me", {
              glyph: "comment",
              label: "Mentioning me",
              count: props.mine.mentioned,
            })}
          </div>

          {labels.plain.length > 0 || labels.groups.length > 0 ? (
            <div class="rail-section">
              <p class="rail-title">Label</p>
              {labels.plain.map((entry) => (
                <RailRow
                  href={list(
                    toggleFacet(
                      props.raw,
                      "label",
                      entry.name,
                      !hasFacet(props.raw, "label", entry.name),
                    ),
                  )}
                  current={hasFacet(props.raw, "label", entry.name)}
                  color={entry.color}
                  label={entry.name}
                  count={entry.count}
                />
              ))}
              {labels.groups.map((group) => (
                <>
                  <p class="rail-scope">{group.scope}</p>
                  {group.rows.map((entry) => (
                    <RailRow
                      scoped
                      title={entry.name}
                      href={list(
                        toggleFacet(
                          props.raw,
                          "label",
                          entry.name,
                          !hasFacet(props.raw, "label", entry.name),
                        ),
                      )}
                      current={hasFacet(props.raw, "label", entry.name)}
                      color={entry.color}
                      label={
                        <>
                          <span class="visually-hidden">{group.scope}::</span>
                          {entry.value}
                        </>
                      }
                      count={entry.count}
                    />
                  ))}
                </>
              ))}
            </div>
          ) : null}

          {milestones.length > 0 ? (
            <div class="rail-section">
              <p class="rail-title">Milestone</p>
              {milestones.map(([title, count]) =>
                facet("milestone", title, { glyph: "circle-dot", count }),
              )}
            </div>
          ) : null}

          {people.length > 0 ? (
            <div class="rail-section">
              <p class="rail-title">Assignee</p>
              {people.map(([login, count]) => facet("assignee", login, { avatar: login, count }))}
            </div>
          ) : null}
        </>
      )}
    </>
  );
}

/** One count per person the rows are assigned to: an issue may name two. */
function assigneeCounts(issues: IssueSummary[]): Array<[string, number]> {
  const counts = new Map<string, number>();
  for (const issue of issues) {
    for (const assignee of issue.assignees ?? []) {
      counts.set(assignee.login, (counts.get(assignee.login) ?? 0) + 1);
    }
  }
  return [...counts.entries()].sort((a, b) =>
    a[0].localeCompare(b[0], undefined, { sensitivity: "base", numeric: true }),
  );
}
