import type { IssueSummary, RepoSummary } from "../pages";
import type { PaneFailure } from "../panes";
import { AttachmentFacts, type AttachmentRow } from "./attachments";
import type { DependencyRow } from "./dependency";
import { IssueFacts } from "./issue-facts";
import type { LinkedRecord } from "./linked";
import { ReactionStrip, type ReactionSummaryJson } from "./reactions";
import { statePill, stateWord } from "./state";
import { RecordReply, RecordThread, type ThreadComment, type ThreadItem } from "./thread";

/**
 * The selected issue, read: the head, its own words and reactions, the facts, the acts,
 * the replies and the reply form. The facts are a component of their own because they
 * carry the pickers; the rest is one reading surface and stays in one place.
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
  /** Files attached to the selected record (0095), read for that record alone. */
  attachments?: AttachmentRow[];
  /**
   * How the head names the record. The repository console's is `#12`, because the page is
   * the repository; a console that spans them says `owner/name#12` (0112).
   */
  recordLabel?: string;
  selected: IssueSummary & { body?: string; created_at?: string };
}) {
  const base = props.base;
  const selected = props.selected;
  // GitHub's object always carries `total_count`; the summary the list returns need not.
  const reactions: ReactionSummaryJson | undefined = selected.reactions
    ? { ...selected.reactions, total_count: selected.reactions.total_count ?? 0 }
    : undefined;
  const body: ThreadItem = {
    login: selected.user?.login ?? "unknown",
    when: selected.created_at ?? selected.updated_at,
    verb: "opened",
    body: selected.body?.trim() ? selected.body : "_No description provided._",
  };
  // A comment's files are drawn under its words, and only a writer may remove one (0099).
  const replies: ThreadItem[] = (props.comments ?? []).map((comment) => ({
    login: comment.user?.login ?? "unknown",
    when: comment.created_at,
    body: comment.body,
    ...(comment.reactions ? { reactions: comment.reactions } : {}),
    ...(comment.attachments && comment.attachments.length > 0
      ? {
          files: comment.attachments.map((file) => ({
            id: file.id,
            name: file.name,
            size: file.size,
            download: `${base}/issues/comments/${comment.id}/attachments/${file.id}`,
            ...(props.canWrite
              ? {
                  remove: {
                    action: `${base}/issues/comments/${comment.id}/attachments/${file.id}/delete`,
                    next: props.href,
                  },
                }
              : {}),
          })),
        }
      : {}),
  }));
  // A strip with nothing to add and nothing to show is a blank row, not a control.
  const showReactions = Boolean(props.viewer) || (reactions?.total_count ?? 0) > 0;
  return (
    <>
      <div class="con__head">
        <div class="cluster" style="gap: var(--s2)">
          <span class="mono muted">{props.recordLabel ?? `#${selected.number}`}</span>
          <span class={statePill(selected.state)}>{stateWord(selected.state)}</span>
          <span class="muted" style="margin-left: auto; font-size: 12.5px">
            {selected.comments} {selected.comments === 1 ? "comment" : "comments"}
          </span>
        </div>
        {/* No byline here: the record's own words below carry it, and a pane that reads
        a line twice spends the room the reply needs. The labels are a fact row below,
        beside the picker that edits them. */}
        <div class="con__title">
          <p class="side-title">{selected.title}</p>
          {/* The record's own commands belong with its title, where a reader looks for
              them, not at the foot of the facts. */}
          {props.viewer ? (
            <div class="con__acts">
              <form method="post" action={`${base}/issues/${selected.number}/state`}>
                <input
                  type="hidden"
                  name="state"
                  value={selected.state === "open" ? "closed" : "open"}
                />
                {/* Back to this pane, not to the record's own page. */}
                <input type="hidden" name="return_to" value={props.href} />
                <button class="btn btn--sm" type="submit">
                  {selected.state === "open" ? "Close issue" : "Reopen issue"}
                </button>
              </form>
              <a class="btn btn--sm" href={`${base}/issues/${selected.number}/edit`}>
                Edit
              </a>
            </div>
          ) : null}
        </div>
      </div>

      {/* The record's own words and its reactions are one block: the hairline below them
      separates the record from its facts, and does not cut the reactions off from the
      words they answer. */}
      <div class="con__record-body">
        <RecordThread items={[body]} />
        {showReactions ? (
          <div class="con__reactions">
            <ReactionStrip
              summary={reactions}
              action={`${base}/issues/${selected.number}/react`}
              next={props.href}
              viewer={props.viewer}
            />
          </div>
        ) : null}
      </div>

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

      {props.attachments ? (
        <AttachmentFacts
          base={base}
          number={selected.number}
          attachments={props.attachments}
          next={props.href}
          canWrite={props.canWrite}
        />
      ) : null}

      {/* Only the replies: the record's own words are above the facts, so the conversation
      is what is left below them. */}
      {replies.length > 0 ? <RecordThread items={replies} /> : null}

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
          files
        />
      ) : (
        <p class="con__reply-note" style="padding: 0 var(--s3) var(--s3)">
          <a href="/login">Sign in</a> to comment.
        </p>
      )}
    </>
  );
}
