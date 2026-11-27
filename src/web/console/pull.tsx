import { Icon } from "../icons";
import type { RepoSummary, RequirementRow } from "../pages";
import { PaneState, type PaneFailure } from "../panes";
import type { CheckRow } from "./checks";
import type { LinkedRecord } from "./linked";
import { pullHref } from "./pull-href";
import { PullList } from "./pull-list";
import { PullRail } from "./pull-rail";
import { PullRecord } from "./pull-record";
import type { ReactionSummaryJson } from "./reactions";
import { ConsoleShell } from "./shell";
import { paletteRecord } from "./state";
import type { ThreadItem } from "./thread";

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
  /**
   * The repository revision this page was drawn from, so the shell can tell a reader their
   * page is stale without a second read (0096, 0098). Absent when it could not be read.
   */
  watermark?: string;
}) {
  const base = `/${props.repo.full_name}`;
  const counts = props.counts;
  const visible = props.pulls.slice(0, props.limit);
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
      live={props.watermark ? { href: `${base}/live`, at: props.watermark } : undefined}
      rail={
        <PullRail
          base={base}
          state={props.state}
          counts={counts}
          recordsFailure={props.recordsFailure}
          href={props.href}
          pulls={props.pulls}
        />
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
        <PullList
          base={base}
          state={props.state}
          pulls={props.pulls}
          visible={visible}
          selected={selected}
          recordsFailure={props.recordsFailure}
          href={props.href}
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
          <PullRecord
            repo={props.repo}
            base={base}
            href={props.href}
            viewer={props.viewer}
            holds={props.holds}
            canDismiss={props.canDismiss}
            thread={props.thread}
            threadFailure={props.threadFailure}
            capacities={props.capacities}
            proposal={props.proposal}
            teams={props.teams}
            checks={props.checks}
            filesFailure={props.filesFailure}
            mergeable={props.mergeable}
            mergeMessage={props.mergeMessage}
            requirements={props.requirements}
            queue={props.queue}
            links={props.links}
            linksFailure={props.linksFailure}
            selected={selected}
          />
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
