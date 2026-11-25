import type { IssueSummary, RepoSummary } from "../pages";
import type { PaneFailure } from "../panes";
import type { DependencyRow } from "./dependency";
import { IssueFacts } from "./issue-facts";
import type { LinkedRecord } from "./linked";
import { ReactionStrip, type ReactionSummaryJson } from "./reactions";
import { statePill, stateWord } from "./state";
import { RecordReply, RecordThread, type ThreadComment } from "./thread";

/**
 * The selected issue, read: the head, the conversation, the reply, the facts and the acts.
 * The facts are a component of their own because they carry the pickers; the rest is one
 * reading surface and stays in one place.
 */
export function IssueRecord(props: {
  repo: RepoSummary & { full_name: string; default_branch: string };
  base: string;
  href: string;
  viewer?: string | null;
  canWrite?: boolean;
  comments?: ThreadComment[];
  commentsFailure?: PaneFailure;
  labels?: Array<{ name: string; color: string }>;
  assignees?: Array<{ login: string }>;
  links?: LinkedRecord[];
  linksFailure?: PaneFailure;
  dependencies?: { blocked_by: DependencyRow[]; blocking: DependencyRow[] };
  selected: IssueSummary & { body?: string; created_at?: string };
}) {
  const base = props.base;
  const selected = props.selected;
  return (
    <>
      <div class="con__head">
        <div class="cluster" style="gap: var(--s2)">
          <span class="mono muted">#{selected.number}</span>
          <span class={statePill(selected.state)}>{stateWord(selected.state)}</span>
          <span class="muted" style="margin-left: auto; font-size: 12.5px">
            {selected.comments} {selected.comments === 1 ? "comment" : "comments"}
          </span>
        </div>
        <p class="side-title">{selected.title}</p>
        {/* No byline here: the first act of the thread below is the same sentence,
        and a pane that reads a line twice spends the room the reply needs.
        The labels are a fact row below, beside the picker that edits them. */}
        <ReactionStrip
          summary={(selected as { reactions?: ReactionSummaryJson }).reactions}
          action={`${base}/issues/${selected.number}/react`}
          next={props.href}
          viewer={props.viewer}
        />
      </div>

      {/* The body is the first act of the conversation, not a section above it:
      a record and its replies are one thread, which is how it reads. */}
      <RecordThread
        items={[
          {
            login: selected.user?.login ?? "unknown",
            when: selected.created_at ?? selected.updated_at,
            verb: "opened",
            body: selected.body?.trim() ? selected.body : "_No description provided._",
          },
          ...(props.comments ?? []).map((comment) => ({
            login: comment.user?.login ?? "unknown",
            when: comment.created_at,
            body: comment.body,
            ...(comment.reactions ? { reactions: comment.reactions } : {}),
          })),
        ]}
      />

      {props.commentsFailure ? (
        <p class="con__reply-note" style="padding: 0 var(--s3) var(--s3)">
          The comments could not be read: {props.commentsFailure.message}
        </p>
      ) : null}

      {props.viewer ? (
        <RecordReply
          action={`${base}/issues/${selected.number}/comments`}
          next={props.href}
          id={`issue-${selected.number}-comment`}
          label="Comment"
          placeholder="Leave a comment"
        />
      ) : (
        <p class="con__reply-note" style="padding: 0 var(--s3) var(--s3)">
          <a href="/login">Sign in</a> to comment.
        </p>
      )}

      <IssueFacts
        repo={props.repo}
        base={base}
        href={props.href}
        canWrite={props.canWrite}
        labels={props.labels}
        assignees={props.assignees}
        links={props.links}
        linksFailure={props.linksFailure}
        dependencies={props.dependencies}
        selected={selected}
      />

      <div class="con__acts">
        {props.viewer ? (
          <form method="post" action={`${base}/issues/${selected.number}/state`}>
            <input
              type="hidden"
              name="state"
              value={selected.state === "open" ? "closed" : "open"}
            />
            {/* Back to this pane, not to the record's own page. */}
            <input type="hidden" name="next" value={props.href} />
            <button class="btn btn--sm" type="submit">
              {selected.state === "open" ? "Close issue" : "Reopen issue"}
            </button>
          </form>
        ) : null}
        {props.viewer ? (
          <a class="btn btn--sm btn--quiet" href={`${base}/issues/${selected.number}/edit`}>
            Edit
          </a>
        ) : null}
      </div>
    </>
  );
}
