import { Avatar } from "./labels";
import { Markdown } from "./markdown";
import { RelativeTime } from "./time";

/**
 * A review thread drawn in the diff (0100).
 *
 * A comment names a line; drawn only in the record pane's conversation it is a remark that
 * happens to mention `src/hooks/reasons.ts:9-12`, and the reader has to go and find the
 * line. Here it sits directly under the row it names, which is what makes the anchor mean
 * something — the same place GitLab puts a discussion and GitHub puts a review thread.
 *
 * This is the pages' own rendering rather than the console's `RecordThread`: the console
 * imports `pages`, and a page that imported the console would close the cycle. The classes
 * are the same ones, so the two cannot look like two different threads.
 */
export interface InlineThread {
  /** The comment that started the thread, as the API names it. */
  id: number;
  login: string;
  when: string;
  body: string;
  /** The end of the range the comment names; a thread is filed under this row. */
  line?: number;
  /** Which side of the diff the anchor is on; absent means the new side. */
  side?: "LEFT" | "RIGHT";
  resolved?: { by?: string | null };
  replies: Array<{ login: string; when: string; body: string }>;
  /** The resolve/reopen form, for a writer. */
  resolution?: { action: string; next: string; resolved: boolean };
  /** Where a reply is posted, for a writer. */
  replyTo?: { action: string; next: string; id: string };
}

/** One thread's rows: the comment, its replies, and the acts a writer may take. */
export function DiffThread(props: { thread: InlineThread }) {
  const thread = props.thread;
  return (
    <div class="diff-thread">
      <article class="con__comment">
        <Avatar login={thread.login} size={20} />
        <div>
          <div class="con__comment-head">
            <span class="con__comment-meta">
              <b>{thread.login}</b>
              <span>
                <RelativeTime value={thread.when} />
              </span>
            </span>
            {(thread.resolved ?? thread.resolution) ? (
              <span class="con__comment-acts">
                {thread.resolved ? (
                  <span class="pill pill--open" title={thread.resolved.by ?? undefined}>
                    Resolved
                  </span>
                ) : null}
                {thread.resolution ? (
                  <form method="post" action={thread.resolution.action}>
                    <input type="hidden" name="next" value={thread.resolution.next} />
                    <input
                      type="hidden"
                      name="resolved"
                      value={thread.resolution.resolved ? "0" : "1"}
                    />
                    <button class="btn btn--sm btn--quiet" type="submit">
                      {thread.resolution.resolved ? "Reopen" : "Resolve"}
                    </button>
                  </form>
                ) : null}
              </span>
            ) : null}
          </div>
          <div class="con__comment-text prose">
            <Markdown source={thread.body} />
          </div>
          {thread.replies.length > 0 ? (
            <div class="con__replies">
              {thread.replies.map((reply) => (
                <article class="con__comment con__comment--reply">
                  <Avatar login={reply.login} size={16} />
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
                  </div>
                </article>
              ))}
            </div>
          ) : null}
          {thread.replyTo ? (
            <details class="con__reply-inline">
              <summary>Reply</summary>
              <form method="post" action={thread.replyTo.action}>
                <input type="hidden" name="next" value={thread.replyTo.next} />
                <textarea class="input" name="body" rows={2} aria-label="Reply" required></textarea>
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
    </div>
  );
}

/**
 * The threads filed under one diff row.
 *
 * A comment with no side names the new side: it was written about the code the pull adds,
 * which is what a reviewer is reading. A comment on a range appears under the range's last
 * line — the row GitHub files it with — rather than under every line it covers.
 */
export function threadsAt(
  threads: InlineThread[],
  row: { line?: number; side: "LEFT" | "RIGHT" },
): InlineThread[] {
  if (row.line === undefined) return [];
  return threads.filter(
    (thread) => thread.line === row.line && (thread.side ?? "RIGHT") === row.side,
  );
}
