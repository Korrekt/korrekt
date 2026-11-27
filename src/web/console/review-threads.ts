import { suggestionOf } from "../../policy/suggestions";
import type { ThreadItem } from "./thread";

/** A line comment as the API answers it (0100, 0101). */
export interface ReviewCommentJson {
  id: number;
  body: string;
  path: string;
  line?: number;
  side?: string;
  start_line?: number;
  start_side?: string;
  in_reply_to_id?: number;
  resolved?: boolean;
  resolved_by?: { login: string } | null;
  created_at: string;
  user?: { login: string } | null;
}

/** `src/hooks.ts:12`, or `src/hooks.ts:9-12` for a range. The anchor, as a reader names it. */
export function anchorOf(comment: ReviewCommentJson): string {
  const first = comment.start_line !== undefined ? comment.start_line : undefined;
  const last = comment.line;
  if (first !== undefined && last !== undefined) return `${comment.path}:${first}-${last}`;
  if (last !== undefined) return `${comment.path}:${last}`;
  return comment.path;
}

/**
 * The line comments as threads (0100).
 *
 * A thread is the comment that started it and the replies that name it, one level deep —
 * the shape the store keeps. The pane draws each thread as one act, so a conversation about
 * one line does not read as unrelated comments that happen to sit near each other, and the
 * resolution belongs to the row a reader resolves.
 *
 * Only a writer is offered the resolve and reply controls; a reader still sees the thread,
 * its resolution and its anchor. A comment carrying a ```suggestion block (0103) draws the
 * proposal under its words, and a writer also gets the form that applies it as one commit.
 */
export function commentThreads(
  comments: ReviewCommentJson[],
  options: { base: string; number: number; next: string; canWrite?: boolean },
): ThreadItem[] {
  const ids = new Set(comments.map((comment) => comment.id));
  const repliesOf = new Map<number, ReviewCommentJson[]>();
  for (const comment of comments) {
    const root = comment.in_reply_to_id;
    if (root === undefined || !ids.has(root)) continue;
    const list = repliesOf.get(root) ?? [];
    list.push(comment);
    repliesOf.set(root, list);
  }

  const item = (comment: ReviewCommentJson, nested: boolean): ThreadItem => {
    const proposal = suggestionOf({
      body: comment.body,
      ...(comment.line !== undefined ? { line: comment.line } : {}),
      ...(comment.start_line !== undefined ? { startLine: comment.start_line } : {}),
    });
    return {
      login: comment.user?.login ?? "unknown",
      when: comment.created_at,
      // The fence is the proposal, not prose: the words are drawn first and the block after
      // it, or a reader sees the same lines twice (0103).
      body: proposal ? proposal.body : comment.body,
      ...(nested ? {} : { path: anchorOf(comment) }),
      ...(proposal
        ? {
            suggestion: {
              replacement: proposal.replacement,
              ...(proposal.startLine !== undefined ? { startLine: proposal.startLine } : {}),
              ...(options.canWrite
                ? {
                    apply: {
                      action: `${options.base}/pull/${options.number}/comments/${comment.id}/apply-suggestion`,
                      next: options.next,
                    },
                  }
                : {}),
            },
          }
        : {}),
    } satisfies ThreadItem;
  };

  return comments
    .filter((comment) => comment.in_reply_to_id === undefined || !ids.has(comment.in_reply_to_id))
    .map((root) => {
      const replies = (repliesOf.get(root.id) ?? []).sort((left, right) =>
        left.created_at.localeCompare(right.created_at),
      );
      const resolved = root.resolved === true;
      const thread = `${options.base}/pull/${options.number}/comments/${root.id}`;
      return {
        ...item(root, false),
        ...(resolved ? { resolved: { by: root.resolved_by?.login ?? null } } : {}),
        ...(options.canWrite
          ? {
              resolution: { action: `${thread}/resolve`, next: options.next, resolved },
              replyTo: { action: `${thread}/reply`, next: options.next, id: `reply-${root.id}` },
            }
          : {}),
        ...(replies.length > 0 ? { replies: replies.map((reply) => item(reply, true)) } : {}),
      } satisfies ThreadItem;
    });
}
