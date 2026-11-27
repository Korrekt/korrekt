import type { ReviewCommentJson } from "../console";
import type { InlineThread } from "../pages";

/**
 * The pull's line comments as the diff draws them (0100).
 *
 * A thread is filed under the row its anchor names: the end of the range on the side the
 * reviewer chose. The console's conversation draws the same threads as one act each; here
 * the anchor is the row above, so the thread carries no path label of its own.
 */
export function inlineThreads(
  comments: ReviewCommentJson[],
  options: { base: string; number: number; next: string; canWrite?: boolean },
): InlineThread[] {
  const ids = new Set(comments.map((comment) => comment.id));
  const repliesOf = new Map<number, ReviewCommentJson[]>();
  for (const comment of comments) {
    if (comment.in_reply_to_id === undefined) continue;
    const list = repliesOf.get(comment.in_reply_to_id) ?? [];
    list.push(comment);
    repliesOf.set(comment.in_reply_to_id, list);
  }

  return comments
    .filter((comment) => comment.in_reply_to_id === undefined || !ids.has(comment.in_reply_to_id))
    .map((root) => {
      const resolved = root.resolved === true;
      const thread = `${options.base}/pull/${options.number}/comments/${root.id}`;
      return {
        id: root.id,
        login: root.user?.login ?? "unknown",
        when: root.created_at,
        body: root.body,
        ...(root.line !== undefined ? { line: root.line } : {}),
        ...(root.side === "LEFT" || root.side === "RIGHT" ? { side: root.side } : {}),
        ...(resolved ? { resolved: { by: root.resolved_by?.login ?? null } } : {}),
        replies: (repliesOf.get(root.id) ?? [])
          .sort((left, right) => left.created_at.localeCompare(right.created_at))
          .map((reply) => ({
            login: reply.user?.login ?? "unknown",
            when: reply.created_at,
            body: reply.body,
          })),
        ...(options.canWrite
          ? {
              resolution: { action: `${thread}/resolve`, next: options.next, resolved },
              replyTo: { action: `${thread}/reply`, next: options.next, id: `reply-${root.id}` },
            }
          : {}),
      } satisfies InlineThread;
    });
}
