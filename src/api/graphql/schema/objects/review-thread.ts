import { renderMarkdown } from "../../../../lib/markdown";
import type { ReviewCommentRecord } from "../../../../store/types";
import { apiUrl, iso, nodeId, numericId } from "../../../v3/helpers";
import { isResolved, threadMembers, type Thread } from "../../../v3/pulls/threads";
import { cursorOf, decodeNode, offsetOf, type GraphQLContext } from "../core";
import { ownerObject, type OwnerObject } from "./repository";

/**
 * A review thread as GraphQL answers it (0100).
 *
 * The thread is not a record: it is the root comment plus the replies that name it, and
 * resolution is one field on the root. The id therefore encodes the root, because that is
 * what a later `resolveReviewThread` has to find again. Comment ids keep the encoding REST
 * already puts in `node_id`, so a client can match the same comment across the two APIs.
 */

export interface ReviewCommentObject {
  __typename: "PullRequestReviewComment";
  id: string;
  databaseId: number;
  url: string;
  body: string;
  bodyHTML: string;
  author: OwnerObject;
  createdAt: string;
  updatedAt: string;
  path: string;
  side: "LEFT" | "RIGHT" | null;
  line: number | null;
  startLine: number | null;
  originalLine: number | null;
  originalStartLine: number | null;
  /** Not answered: a diff-hunk index needs the hunk, which is not stored (0101). */
  position: null;
  originalPosition: null;
  /** Not answered: the commit a comment was written against is not stored either. */
  commit: null;
  originalCommit: null;
  diffHunk: string;
  state: "PENDING" | "SUBMITTED";
  replyTo: {
    __typename: "PullRequestReviewComment";
    id: string;
    databaseId: number;
  } | null;
  pullRequestReview: {
    __typename: "PullRequestReview";
    id: string;
    databaseId: number;
  } | null;
  /** Empty: a review comment is not a subject the reactions route addresses (0081). */
  reactionGroups: [];
  viewerCanUpdate: boolean;
  viewerCanDelete: boolean;
}

export interface ReviewThreadObject {
  __typename: "PullRequestReviewThread";
  id: string;
  key: string;
  pullNumber: number;
  root: ReviewCommentRecord;
  /** The root, then its replies in the order they were written. */
  members: ReviewCommentRecord[];
  isResolved: boolean;
  isOutdated: boolean;
  path: string;
  line: number | null;
  startLine: number | null;
  /** The anchor does not move, so the original line is the line (0100). */
  originalLine: number | null;
  originalStartLine: number | null;
  subjectType: "LINE";
  diffSide: "LEFT" | "RIGHT";
  viewerCanResolve: boolean;
  viewerCanUnresolve: boolean;
  viewerCanReply: boolean;
  /** The rule the REST write routes enforce; a comment's delete control reads it. */
  viewerCanWrite: boolean;
  resolvedBy: OwnerObject | null;
}

export function threadNodeId(key: string, root: ReviewCommentRecord): string {
  return nodeId("PullRequestReviewThread", `${key}#${root.id}`);
}

/** The repository and root a thread id names, or `undefined` when it names nothing here. */
export function decodeThreadId(id: string): { key: string; rootId: string } | undefined {
  const decoded = decodeNode(id);
  if (decoded?.kind !== "PullRequestReviewThread") return undefined;
  const separator = decoded.rest.lastIndexOf("#");
  if (separator <= 0) return undefined;
  return { key: decoded.rest.slice(0, separator), rootId: decoded.rest.slice(separator + 1) };
}

/**
 * The anchor a comment reads with, as GitHub shows it: a reply is on its thread's lines.
 * A reply inherits the thread's anchor at write time (0100, 0101); when a record written
 * before that landed has none of its own, the root's is the honest answer.
 */
function anchorOf(comment: ReviewCommentRecord, root: ReviewCommentRecord) {
  const reply = comment.inReplyTo !== undefined && root.id !== comment.id;
  const fallback = reply ? root : undefined;
  return {
    path: comment.path || fallback?.path || "",
    line: comment.line ?? fallback?.line ?? null,
    startLine: comment.startLine ?? fallback?.startLine ?? null,
    side: comment.side ?? fallback?.side ?? null,
  };
}

export function reviewCommentObject(
  ctx: GraphQLContext,
  key: string,
  comment: ReviewCommentRecord,
  root: ReviewCommentRecord = comment,
  viewerCanWrite = false,
): ReviewCommentObject {
  const anchor = anchorOf(comment, root);
  const id = numericId(comment.id);
  return {
    __typename: "PullRequestReviewComment",
    id: nodeId("PullRequestReviewComment", comment.id),
    databaseId: id,
    url: apiUrl(ctx.deps, `/repos/${key}/pulls/comments/${id}`),
    body: comment.body,
    // The same renderer the rest of the schema and the web console use: raw HTML is text and
    // link schemes are allowlisted, because a review comment is user content.
    bodyHTML: renderMarkdown(comment.body),
    author: ownerObject(ctx, comment.author.login),
    // A review comment has no edit history of its own, so both stamps are its creation.
    createdAt: iso(comment.createdAt),
    updatedAt: iso(comment.createdAt),
    path: anchor.path,
    side: anchor.side,
    line: anchor.line,
    startLine: anchor.startLine,
    // The anchor does not move: it is the path and line the comment was written on, not a
    // position re-resolved against a newer head (0100), so "original" is the same number.
    originalLine: anchor.line,
    originalStartLine: anchor.startLine,
    position: null,
    originalPosition: null,
    commit: null,
    originalCommit: null,
    // A hunk is the diff the comment was written against. Korrekt stores the anchor and not
    // the diff, and reading one per comment would be a substrate call per field; an empty
    // string says "not answered" rather than inventing context.
    diffHunk: "",
    state: "SUBMITTED",
    replyTo: comment.inReplyTo
      ? {
          __typename: "PullRequestReviewComment",
          id: nodeId("PullRequestReviewComment", comment.inReplyTo),
          databaseId: numericId(comment.inReplyTo),
        }
      : null,
    pullRequestReview: comment.reviewId
      ? {
          __typename: "PullRequestReview",
          id: nodeId("PullRequestReview", comment.reviewId),
          databaseId: numericId(comment.reviewId),
        }
      : null,
    reactionGroups: [],
    viewerCanUpdate: false,
    viewerCanDelete: viewerCanWrite,
  };
}

/**
 * `viewerCanResolve` and `viewerCanUnresolve` are the control a writer sees, so each is
 * true only in the state its button applies to; `viewerCanReply` is the writer's rule the
 * REST route enforces (0100).
 */
export function threadObject(
  ctx: GraphQLContext,
  key: string,
  pullNumber: number,
  thread: Thread,
  viewerCanWrite: boolean,
): ReviewThreadObject {
  const resolved = isResolved(thread.root);
  return {
    __typename: "PullRequestReviewThread",
    id: threadNodeId(key, thread.root),
    key,
    pullNumber,
    root: thread.root,
    members: [thread.root, ...thread.replies],
    isResolved: resolved,
    // Outdated means the anchor no longer exists in the head. Korrekt does not read a diff
    // to answer it, and a comment left behind by a force-push is drawn at the edge of its
    // file rather than hidden (0101), so this says what it knows: not determined as
    // outdated.
    isOutdated: false,
    path: thread.root.path,
    line: thread.root.line ?? null,
    startLine: thread.root.startLine ?? null,
    originalLine: thread.root.line ?? null,
    originalStartLine: thread.root.startLine ?? null,
    subjectType: "LINE",
    // GitHub defaults a comment's side to RIGHT when the client names none; the REST JSON
    // omits the field for the same records.
    diffSide: thread.root.side ?? "RIGHT",
    viewerCanResolve: viewerCanWrite && !resolved,
    viewerCanUnresolve: viewerCanWrite && resolved,
    viewerCanReply: viewerCanWrite,
    viewerCanWrite,
    resolvedBy: thread.root.resolvedBy ? ownerObject(ctx, thread.root.resolvedBy.login) : null,
  };
}

function page<T>(items: T[], args: { first?: number | null; after?: string | null }): T[] {
  const first = Math.min(100, Math.max(1, args.first ?? 100));
  const offset = offsetOf(args.after);
  return items.slice(offset, offset + first);
}

export function threadConnection(
  ctx: GraphQLContext,
  key: string,
  pullNumber: number,
  threads: Thread[],
  viewerCanWrite: boolean,
  args: { first?: number | null; after?: string | null },
): Record<string, unknown> {
  const pageItems = page(threads, args);
  const offset = offsetOf(args.after);
  const objects = () =>
    pageItems.map((thread) => threadObject(ctx, key, pullNumber, thread, viewerCanWrite));
  return {
    nodes: objects(),
    // The extension reads threads through `edges`, so a connection without them fails
    // validation and the client loses the whole query, not just the cursor.
    edges: objects().map((node, index) => ({ cursor: cursorOf(offset + index), node })),
    totalCount: threads.length,
    pageInfo: {
      hasNextPage: offset + pageItems.length < threads.length,
      hasPreviousPage: offset > 0,
      endCursor: pageItems.length > 0 ? cursorOf(offset + pageItems.length) : null,
      startCursor: pageItems.length > 0 ? cursorOf(offset) : null,
    },
  };
}

export function reviewCommentConnection(
  ctx: GraphQLContext,
  key: string,
  comments: ReviewCommentRecord[],
  root: ReviewCommentRecord,
  args: { first?: number | null; after?: string | null },
  viewerCanWrite = false,
): Record<string, unknown> {
  const pageItems = page(comments, args);
  const offset = offsetOf(args.after);
  const objects = () =>
    pageItems.map((comment) => reviewCommentObject(ctx, key, comment, root, viewerCanWrite));
  return {
    nodes: objects(),
    edges: objects().map((node, index) => ({ cursor: cursorOf(offset + index), node })),
    totalCount: comments.length,
    pageInfo: {
      hasNextPage: offset + pageItems.length < comments.length,
      hasPreviousPage: offset > 0,
      endCursor: pageItems.length > 0 ? cursorOf(offset + pageItems.length) : null,
      startCursor: pageItems.length > 0 ? cursorOf(offset) : null,
    },
  };
}

/** The thread a write changed, read back from one list so a reply is never guessed at. */
export function threadAfterWrite(
  comments: readonly ReviewCommentRecord[],
  rootId: string,
): Thread | undefined {
  const root = comments.find((comment) => comment.id === rootId);
  if (!root) return undefined;
  return { root, replies: threadMembers(comments, root).slice(1) };
}
