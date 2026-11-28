import type { TokenClaims } from "../../../enroute/hooks/token";
import { clientIp, clientUserAgent, type AuditInput } from "../../../lib/audit";
import { notifyMentions } from "../../../policy/mentions";
import { notify } from "../../../policy/notifications";
import { ConflictError } from "../../../store/jsonl";
import type { Actor, PullRecord, ReviewCommentRecord, RepoStore } from "../../../store/types";
import { htmlUrl, numericId, putWithAuditInput, type ApiDeps } from "../helpers";
import { threadRoot } from "./threads";

/**
 * Every write a review thread accepts, in one place (0100, 0013).
 *
 * The REST routes and the GraphQL subset both create comments and resolve threads, so the
 * record shape, the inherited anchor and the `review.thread` audit entry live here rather
 * than in either caller. A thread resolved over GraphQL and one resolved over REST are the
 * same fact, with the same audit record.
 */

/**
 * A range is inclusive and ordered: a start after its end is a typo, not a span (0101).
 * Returns the refusal message, or `undefined` when the pair is acceptable.
 */
export function rangeRefusal(
  startLine: number | undefined,
  line: number | undefined,
): string | undefined {
  if (startLine !== undefined && line === undefined)
    return "start_line needs a line to end the range.";
  if (startLine !== undefined && line !== undefined && startLine > line)
    return "start_line cannot come after line.";
  return undefined;
}

export interface NewReviewComment {
  pullNumber: number;
  author: Actor;
  path: string;
  line?: number;
  side?: "LEFT" | "RIGHT";
  startLine?: number;
  startSide?: "LEFT" | "RIGHT";
  body: string;
  /** The comment being answered, when this one is a reply; a reply joins its root's thread. */
  parent?: ReviewCommentRecord;
  now: number;
}

/** A comment or reply as it is stored, wherever it was written from. */
export function newReviewComment(input: NewReviewComment): ReviewCommentRecord {
  return {
    id: crypto.randomUUID(),
    version: 1,
    pullNumber: input.pullNumber,
    author: input.author,
    // A reply sits where its thread sits: the anchor is the conversation's.
    path: input.parent ? input.parent.path : input.path,
    ...(input.line !== undefined ? { line: input.line } : {}),
    ...(input.side ? { side: input.side } : {}),
    ...(input.startLine !== undefined ? { startLine: input.startLine } : {}),
    ...(input.startSide ? { startSide: input.startSide } : {}),
    ...(input.parent ? { inReplyTo: threadRoot(input.parent) } : {}),
    body: input.body,
    createdAt: input.now,
  };
}

/**
 * The people a new comment concerns: the pull's author, whoever was asked to review, and —
 * for a reply — the person whose comment opened the thread (0022). A reviewer who never
 * hears back is a reviewer who stops reviewing.
 */
export async function announceReviewComment(
  deps: ApiDeps,
  key: string,
  pull: Pick<PullRecord, "number" | "author" | "requestedReviewers" | "title">,
  actorLogin: string,
  parentAuthor: string | undefined,
  body: string,
): Promise<void> {
  const url = htmlUrl(deps, `/${key}/pull/${pull.number}`);
  await notify(deps, {
    logins: [pull.author.login, ...(pull.requestedReviewers ?? []), parentAuthor],
    actor: actorLogin,
    repo: key,
    subjectType: "pull",
    subjectNumber: pull.number,
    reason: "comment",
    title: pull.title,
    url,
  });
  await notifyMentions(deps, {
    text: body,
    actor: actorLogin,
    repo: key,
    subjectType: "pull",
    subjectNumber: pull.number,
    title: pull.title,
    url,
  });
}

/**
 * The audited compare-and-set a thread change goes through.
 *
 * `resolve` and `unresolve` both land on the thread's root, whether the caller named the
 * root or a reply, and the write is audited as `review.thread` in the same transaction
 * (0013). The retry is repeated here rather than reused from the issue helper because these
 * records live in the pull's bucket and carry their own audit action.
 */
export async function mutateComment(
  deps: ApiDeps,
  claims: Pick<TokenClaims, "sub" | "login"> | null | undefined,
  header: ((name: string) => string | undefined) | undefined,
  key: string,
  repo: RepoStore,
  id: string,
  change: (comment: ReviewCommentRecord) => ReviewCommentRecord,
): Promise<ReviewCommentRecord | undefined> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const current = await repo.reviewComments.get(id);
    if (!current) return undefined;
    const next = { ...change(current), version: current.version + 1 };
    const ip = header ? clientIp({ get: header }) : undefined;
    const userAgent = header ? clientUserAgent({ get: header }) : undefined;
    const audit: AuditInput = {
      at: deps.now(),
      actor: claims ? { sub: claims.sub, login: claims.login } : null,
      action: "review.thread",
      scope: key,
      target: `${key}#${current.pullNumber}`,
      ...(ip ? { ip } : {}),
      ...(userAgent ? { userAgent } : {}),
      detail: { comment: numericId(current.id), resolved: next.resolvedAt !== undefined },
    };
    try {
      return await putWithAuditInput(deps, repo.reviewComments, next, current.version, audit);
    } catch (error) {
      if (error instanceof ConflictError) continue;
      throw error;
    }
  }
  throw new ConflictError(`review comment ${id} kept changing`);
}
