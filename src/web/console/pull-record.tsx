import type { RepoSummary, RequirementRow } from "../pages";
import { Avatar, RelativeTime } from "../pages";
import type { PaneFailure } from "../panes";
import type { CheckRow } from "./checks";
import type { LinkedRecord } from "./linked";
import { PullFacts } from "./pull-facts";
import type { PullRow } from "./pull";
import { ReactionStrip } from "./reactions";
import { statePill, stateWord } from "./state";
import { RecordReply, RecordThread, type ThreadItem } from "./thread";

/**
 * The selected pull, read: the head, the holds that block it, the facts, the acts, the
 * conversation and the review form. The facts — the rows the merge gate fills — are beside it.
 */
export function PullRecord(props: {
  repo: RepoSummary & { full_name: string; default_branch: string };
  base: string;
  href: string;
  viewer?: string | null;
  holds?: Array<{ id: number; login: string }>;
  canDismiss?: boolean;
  thread?: ThreadItem[];
  threadFailure?: PaneFailure;
  capacities?: Array<{ key: string; label: string }>;
  proposal?: { owner: string; draft: boolean; canManage: boolean } | null;
  teams?: Array<{ id: string; name: string }>;
  checks?: CheckRow[];
  filesFailure?: PaneFailure;
  mergeable?: boolean;
  mergeMessage?: string;
  requirements?: RequirementRow[];
  queue?: { state: string; error?: string | null };
  links?: LinkedRecord[];
  linksFailure?: PaneFailure;
  selected: PullRow;
}) {
  const base = props.base;
  const selected = props.selected;
  return (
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
            {selected.user?.login ?? "unknown"} wants to merge <code>{selected.head.ref}</code> into{" "}
            <code>{selected.base.ref}</code>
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
                  <input type="hidden" name="return_to" value={props.href} />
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

      <PullFacts
        repo={props.repo}
        base={base}
        href={props.href}
        selected={selected}
        viewer={props.viewer}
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
      />

      <div class="con__acts">
        {props.proposal?.canManage && selected.state === "open" ? (
          <form
            method="post"
            action={`/repos/${props.repo.full_name}/proposals/${selected.number}`}
          >
            <input type="hidden" name="draft" value={props.proposal.draft ? "0" : "1"} />
            <input type="hidden" name="return_to" value={props.href} />
            <button class="btn btn--sm" type="submit">
              {props.proposal.draft ? "Mark ready for review" : "Convert to draft"}
            </button>
          </form>
        ) : null}
        {selected.state === "open" && props.viewer ? (
          props.queue ? (
            props.queue.state === "queued" || props.queue.state === "failed" ? (
              <form method="post" action={`${base}/pull/${selected.number}/dequeue`}>
                <input type="hidden" name="return_to" value={props.href} />
                <button class="btn btn--sm" type="submit">
                  Remove from queue
                </button>
              </form>
            ) : null
          ) : (
            <form method="post" action={`${base}/pull/${selected.number}/enqueue`}>
              <input type="hidden" name="sha" value={selected.head.sha} />
              <input type="hidden" name="return_to" value={props.href} />
              <button class="btn btn--sm" type="submit" disabled={!props.mergeable}>
                Add to merge queue
              </button>
            </form>
          )
        ) : null}
        {selected.state === "open" && props.viewer ? (
          <form method="post" action={`${base}/pull/${selected.number}/merge`}>
            <input type="hidden" name="merge_method" value="squash" />
            <input type="hidden" name="return_to" value={props.href} />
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
            <input type="hidden" name="return_to" value={props.href} />
            <button class="btn btn--sm" type="submit">
              Close pull request
            </button>
          </form>
        ) : null}
      </div>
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
    </>
  );
}
