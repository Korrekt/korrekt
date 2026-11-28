import type { ReviewCommentRecord } from "../../../store/types";
import { apiUrl, htmlUrl, iso, nodeId, numericId, userJson, type ApiDeps } from "../helpers";

/**
 * Review threads (0100): the line comments of a pull, grouped by the comment that started
 * them.
 *
 * A thread is not a record. It is the root comment plus every reply that names it — the
 * shape `inReplyTo` already had — and resolution is a fact on the root. One level only: a
 * reply to a reply names the same root, so a thread is a set and never a tree, and "is this
 * thread resolved" is one field on one comment rather than a walk.
 */

/** The id of the comment that started this one's thread: itself, for a root. */
export function threadRoot(comment: ReviewCommentRecord): string {
  return comment.inReplyTo ?? comment.id;
}

export function isResolved(root: ReviewCommentRecord): boolean {
  return root.resolvedAt !== undefined;
}

/**
 * The thread a comment belongs to, from one read of the pull's comments.
 *
 * `undefined` when the id names nothing, and a reply whose root has gone is its own root:
 * the alternative is a comment that cannot be read because the record above it was deleted.
 */
export function threadOf(
  comments: readonly ReviewCommentRecord[],
  id: string,
): ReviewCommentRecord | undefined {
  const byId = new Map(comments.map((comment) => [comment.id, comment]));
  const found = byId.get(id);
  if (!found) return undefined;
  return byId.get(threadRoot(found)) ?? found;
}

/** The comments of one thread, oldest first: the root, then its replies in order. */
export function threadMembers(
  comments: readonly ReviewCommentRecord[],
  root: ReviewCommentRecord,
): ReviewCommentRecord[] {
  return comments
    .filter((comment) => threadRoot(comment) === root.id)
    .sort((left, right) => left.createdAt - right.createdAt);
}

/**
 * The threaded view: a root per thread, each with its replies, in the order the roots were
 * written. This is what a reader sees, and what the gate counts (0101).
 */
export interface Thread {
  root: ReviewCommentRecord;
  replies: ReviewCommentRecord[];
}

export function threadsOf(comments: readonly ReviewCommentRecord[]): Thread[] {
  const ids = new Set(comments.map((comment) => comment.id));
  const roots = comments
    .filter((comment) => comment.inReplyTo === undefined || !ids.has(comment.inReplyTo))
    .sort((left, right) => left.createdAt - right.createdAt);
  return roots.map((root) => ({ root, replies: threadMembers(comments, root).slice(1) }));
}

/**
 * A comment as a client reads it.
 *
 * `in_reply_to_id` and the resolution keep GitHub's own vocabulary where GitHub has one;
 * `resolved`/`resolved_by` are Korrekt's, because GitHub only answers resolution through
 * GraphQL and a REST client here has to be able to read it.
 */
export async function reviewCommentJson(deps: ApiDeps, key: string, comment: ReviewCommentRecord) {
  const id = numericId(comment.id);
  return {
    id,
    node_id: nodeId("PullRequestReviewComment", comment.id),
    url: apiUrl(deps, `/repos/${key}/pulls/comments/${id}`),
    html_url: htmlUrl(deps, `/${key}/pull/${comment.pullNumber}#discussion_r${id}`),
    pull_request_url: apiUrl(deps, `/repos/${key}/pulls/${comment.pullNumber}`),
    user: await userJson(deps, comment.author.login),
    body: comment.body,
    path: comment.path,
    ...(comment.line !== undefined ? { line: comment.line } : {}),
    ...(comment.side ? { side: comment.side } : {}),
    ...(comment.startLine !== undefined ? { start_line: comment.startLine } : {}),
    ...(comment.startSide ? { start_side: comment.startSide } : {}),
    ...(comment.inReplyTo ? { in_reply_to_id: numericId(comment.inReplyTo) } : {}),
    resolved: isResolved(comment),
    ...(comment.resolvedAt !== undefined ? { resolved_at: iso(comment.resolvedAt) } : {}),
    resolved_by: comment.resolvedBy ? await userJson(deps, comment.resolvedBy.login) : null,
    created_at: iso(comment.createdAt),
    updated_at: iso(comment.createdAt),
    author_association: "MEMBER",
  };
}
