import { MarkdownEditor } from "../markdown-editor";
import { Avatar, Markdown, RelativeTime } from "../pages";
import { ThreadFiles, type ThreadFile as CommentFile } from "./attachments";
import { REACTIONS, type ReactionSummaryJson } from "./reactions";
import { SuggestionProposal, type ThreadSuggestion } from "./suggestion";

/**
 * One act in a record's conversation: who, when, and what they said.
 *
 * The body is the record's own words, so it is rendered as Markdown like everywhere else;
 * a review also names the file and line it was written on, which is the only difference
 * between a review comment and a comment.
 */
/** One comment as both consoles receive it: the API's issue-comment shape. */
export interface ThreadComment {
  id: number;
  body: string;
  created_at: string;
  user?: { login: string } | null;
  /** What people reacted with, drawn as counts beside the comment (0081). */
  reactions?: ReactionSummaryJson;
  /** The files the comment carries (0099), read with the comment itself. */
  attachments?: Array<{
    id: number;
    name: string;
    size: number;
    content_type?: string;
    created_at?: string;
    uploader?: { login: string } | null;
  }>;
}

export interface ThreadItem {
  login: string;
  /** ISO timestamp, or the sentence a first item uses instead ("opened 3 days ago"). */
  when: string;
  /** The word after the name: "opened", "commented", "approved", "requested changes". */
  verb?: string;
  body: string;
  path?: string;
  badge?: { class: string; word: string };
  /** What people reacted with on this act (0081), drawn as counts in its head. */
  reactions?: ReactionSummaryJson;
  /** Files this act carries, under its words (0099). */
  files?: CommentFile[];
  /**
   * A resolved review thread (0100). The badge says so, the row reads quieter, and the
   * control beside it is the one that reopens it.
   */
  resolved?: { by?: string | null };
  /** The resolve/reopen form, offered to a writer and drawn beside the badge. */
  resolution?: { action: string; next: string; resolved: boolean };
  /**
   * A proposed edit under the comment's words (0103): the ```suggestion block as the lines
   * it would put in the file, and — for a writer — the form that applies it as one commit.
   */
  suggestion?: ThreadSuggestion;
  /** The replies to this thread's first comment, in the order they were written. */
  replies?: ThreadItem[];
  /** Where a reply is posted, when this act is a thread that can be answered. */
  replyTo?: { action: string; next: string; id: string };
}

/**
 * The conversation, as the pane's spine: one speaker per row, a hairline between them.
 *
 * It is deliberately not the page's `.timeline`: that is a card inside a column with room
 * to breathe, and this pane is a reading surface for one record. Same content, tighter
 * rhythm, no heading per part — a "Body" heading above one paragraph cost three lines of
 * chrome and pushed the reply out of sight.
 */
export function RecordThread(props: { items: ThreadItem[]; empty?: string }) {
  if (props.items.length === 0) {
    return (
      <p class="muted" style="padding: var(--s3)">
        {props.empty ?? "Nothing said yet."}
      </p>
    );
  }
  return (
    <div class="con__thread">
      {props.items.map((item) => (
        <article class="con__comment">
          <Avatar login={item.login} size={26} />
          <div>
            <div class="con__comment-head">
              {/* Who and when wrap among themselves; the acts at the end never do, because a
                  control stranded on its own line is not a control on that comment (0100). */}
              <span class="con__comment-meta">
                <b>{item.login}</b>
                {item.badge ? <span class={item.badge.class}>{item.badge.word}</span> : null}
                {item.path ? <code>{item.path}</code> : null}
                <span>
                  {item.verb ? `${item.verb} ` : ""}
                  <RelativeTime value={item.when} />
                </span>
              </span>
              {/* The thread's state and its control are one thing, drawn together at the end:
                  `Resolved` and `Reopen` describe the same object, and a pill stranded on its
                  own line reads as the comment's state (0100). */}
              {(item.resolved ??
              item.resolution ??
              (item.reactions && item.reactions.total_count > 0)) ? (
                <span class="con__comment-acts">
                  {item.reactions && item.reactions.total_count > 0 ? (
                    <span class="cluster" style="gap: var(--s1)">
                      {REACTIONS.filter(
                        (reaction) => (item.reactions?.[reaction.content] ?? 0) > 0,
                      ).map((reaction) => (
                        <span class="pill" title={reaction.label}>
                          <span aria-hidden="true">{reaction.glyph}</span>
                          <span class="num">{item.reactions?.[reaction.content] ?? 0}</span>
                        </span>
                      ))}
                    </span>
                  ) : null}
                  {item.resolved ? (
                    <span class="pill pill--open" title={item.resolved.by ?? undefined}>
                      Resolved
                    </span>
                  ) : null}
                  {item.resolution ? (
                    <form method="post" action={item.resolution.action}>
                      <input type="hidden" name="return_to" value={item.resolution.next} />
                      <input
                        type="hidden"
                        name="resolved"
                        value={item.resolution.resolved ? "0" : "1"}
                      />
                      <button class="btn btn--sm btn--quiet" type="submit">
                        {item.resolution.resolved ? "Reopen" : "Resolve"}
                      </button>
                    </form>
                  ) : null}
                </span>
              ) : null}
            </div>
            <div class="con__comment-text prose">
              <Markdown source={item.body} />
            </div>
            {item.suggestion ? <SuggestionProposal suggestion={item.suggestion} /> : null}
            {item.files && item.files.length > 0 ? <ThreadFiles files={item.files} /> : null}
            {item.replies && item.replies.length > 0 ? (
              <div class="con__replies">
                {item.replies.map((reply) => (
                  <article class="con__comment con__comment--reply">
                    <Avatar login={reply.login} size={20} />
                    <div>
                      <div class="con__comment-head">
                        <b>{reply.login}</b>
                        <span>
                          <RelativeTime value={reply.when} />
                        </span>
                      </div>
                      <div class="con__comment-text prose">
                        <Markdown source={reply.body} />
                      </div>
                      {reply.suggestion ? (
                        <SuggestionProposal suggestion={reply.suggestion} />
                      ) : null}
                      {reply.files && reply.files.length > 0 ? (
                        <ThreadFiles files={reply.files} />
                      ) : null}
                    </div>
                  </article>
                ))}
              </div>
            ) : null}
            {item.replyTo ? (
              <details class="con__reply-inline">
                <summary>Reply</summary>
                <form method="post" action={item.replyTo.action}>
                  <input type="hidden" name="return_to" value={item.replyTo.next} />
                  <MarkdownEditor
                    id={item.replyTo.id}
                    name="body"
                    label="Reply"
                    rows={2}
                    placeholder="Reply in this thread"
                  />
                  <div class="form__actions">
                    <button class="btn btn--sm btn--primary" type="submit">
                      Reply
                    </button>
                  </div>
                </form>
              </details>
            ) : null}
          </div>
        </article>
      ))}
    </div>
  );
}

/**
 * The reply, in the column of the comments it follows.
 *
 * The form carries the console's own address as `return_to` (0112) so the post comes back
 * here and not to the record's full page: replying must not throw the reader out of the
 * console, which was the whole reason the pane grew a reply.
 */
export function RecordReply(props: {
  action: string;
  next: string;
  id: string;
  placeholder: string;
  label: string;
  /** Pulls take a review, which has three endings; an issue has one. */
  review?: boolean;
  /** The capacities this reviewer may approve as; one is a fact, more are a choice (0030). */
  capacities?: Array<{ key: string; label: string }>;
  note?: string;
  /**
   * This reply can carry files (0099). The form becomes multipart and gains one input; the
   * post creates the comment, then the files name it.
   */
  files?: boolean;
}) {
  return (
    <form
      class="con__reply"
      method="post"
      action={props.action}
      {...(props.files ? { enctype: "multipart/form-data" } : {})}
    >
      <input type="hidden" name="return_to" value={props.next} />
      <MarkdownEditor
        id={props.id}
        name="body"
        label={props.label}
        rows={3}
        placeholder={props.placeholder}
      />
      {props.capacities && props.capacities.length > 0 ? (
        props.capacities.length > 1 ? (
          <label class="field">
            <span class="field__label">Approving as</span>
            <select class="select" name="capacity">
              {props.capacities.map((capacity) => (
                <option value={capacity.key}>{capacity.label}</option>
              ))}
            </select>
          </label>
        ) : (
          <input type="hidden" name="capacity" value={props.capacities[0]?.key} />
        )
      ) : null}
      {props.files ? (
        <label class="field">
          <span class="field__label">Files</span>
          <input class="input" type="file" name="file" multiple />
          <span class="field__hint">
            Attached to the comment when you post it. A file alone is not a comment.
          </span>
        </label>
      ) : null}
      <div class="form__actions">
        {props.review ? (
          <>
            <button class="btn btn--sm" name="event" value="COMMENT" type="submit">
              Comment
            </button>
            <button class="btn btn--primary btn--sm" name="event" value="APPROVE" type="submit">
              Approve
            </button>
            <button class="btn btn--sm" name="event" value="REQUEST_CHANGES" type="submit">
              Request changes
            </button>
          </>
        ) : (
          <button class="btn btn--primary btn--sm" type="submit">
            Comment
          </button>
        )}
      </div>
      {props.note ? <p class="con__reply-note">{props.note}</p> : null}
    </form>
  );
}
