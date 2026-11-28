import { type GraphQLSchema } from "graphql";

import type { ReviewCommentRecord, RepoStore } from "../../../store/types";
import { actorFromClaims, canWrite } from "../../v3/helpers";
import {
  announceReviewComment,
  mutateComment,
  newReviewComment,
  rangeRefusal,
} from "../../v3/pulls/thread-writes";
import { contextAccess, field, type GraphQLContext } from "./core";
import { findPullAsync } from "./objects/records";
import {
  decodeThreadId,
  reviewCommentObject,
  threadAfterWrite,
  threadObject,
  type ReviewThreadObject,
} from "./objects/review-thread";

/** The refusal the REST route's `loadRepo(…, "write")` gives, in GraphQL's error channel. */
const NO_WRITE = "You do not have write access to this repository.";

interface NamedThread {
  key: string;
  repo: RepoStore;
  root: ReviewCommentRecord;
}

/**
 * The thread a thread id names, with the caller's write checked first.
 *
 * A thread id encodes the repository and the root comment, so a client that kept the id
 * from a read can resolve without another lookup — and a reply's resolution still lands on
 * the root (0100).
 */
async function namedThread(ctx: GraphQLContext, id: unknown): Promise<NamedThread> {
  const decoded = decodeThreadId(String(id ?? ""));
  if (!decoded) throw new Error("Not Found");
  if (!canWrite(await contextAccess(ctx), decoded.key)) throw new Error(NO_WRITE);
  const repo = ctx.deps.store.repo(decoded.key);
  const root = await repo.reviewComments.get(decoded.rootId);
  if (!root) throw new Error("Not Found");
  return { key: decoded.key, repo, root };
}

/** The thread as the mutation answers it, read back after the write so replies are real. */
async function answerThread(
  ctx: GraphQLContext,
  named: NamedThread,
  root: ReviewCommentRecord,
): Promise<ReviewThreadObject> {
  const comments = await named.repo.reviewComments.list();
  const thread = threadAfterWrite(comments, root.id) ?? { root, replies: [] };
  return threadObject(ctx, named.key, root.pullNumber, thread, true);
}

export function registerReviewThreadMutations(schema: GraphQLSchema): void {
  /**
   * Resolving and reopening are the same audited write REST performs (0100, 0013): both go
   * through `mutateComment`, so a thread resolved here and one resolved over the REST route
   * are one fact with one `review.thread` record.
   */
  field(schema, "Mutation", "resolveReviewThread").resolve = async (
    _source,
    args: { input: Record<string, any> },
    context,
  ) => {
    const ctx = context as GraphQLContext;
    const input = args.input;
    const named = await namedThread(ctx, input.threadId);
    const actor = actorFromClaims(ctx.claims, ctx.deps.publicUrl);
    const updated = await mutateComment(
      ctx.deps,
      ctx.claims,
      undefined,
      named.key,
      named.repo,
      named.root.id,
      (current) => ({ ...current, resolvedAt: ctx.deps.now(), resolvedBy: actor }),
    );
    if (!updated) throw new Error("Not Found");
    return {
      thread: await answerThread(ctx, named, updated),
      clientMutationId: input.clientMutationId ?? null,
    };
  };

  field(schema, "Mutation", "unresolveReviewThread").resolve = async (
    _source,
    args: { input: Record<string, any> },
    context,
  ) => {
    const ctx = context as GraphQLContext;
    const input = args.input;
    const named = await namedThread(ctx, input.threadId);
    const updated = await mutateComment(
      ctx.deps,
      ctx.claims,
      undefined,
      named.key,
      named.repo,
      named.root.id,
      (current) => {
        const { resolvedAt: _at, resolvedBy: _by, ...rest } = current;
        return rest;
      },
    );
    if (!updated) throw new Error("Not Found");
    return {
      thread: await answerThread(ctx, named, updated),
      clientMutationId: input.clientMutationId ?? null,
    };
  };

  /**
   * A new thread is a root comment: the same record the REST `POST …/comments` stores, and
   * the same notifications go out, because a reviewer who never hears back stops reviewing.
   */
  field(schema, "Mutation", "addPullRequestReviewThread").resolve = async (
    _source,
    args: { input: Record<string, any> },
    context,
  ) => {
    const ctx = context as GraphQLContext;
    const input = args.input;
    const found = await findPullAsync(ctx, String(input.pullRequestId ?? ""));
    if (!found) throw new Error("Not Found");
    if (!canWrite(await contextAccess(ctx), found.key)) throw new Error(NO_WRITE);

    const path = typeof input.path === "string" ? input.path : "";
    if (path === "") throw new Error("path is required.");
    const start = typeof input.startLine === "number" ? input.startLine : undefined;
    const end = typeof input.line === "number" ? input.line : undefined;
    const refused = rangeRefusal(start, end);
    if (refused) throw new Error(refused);

    const actor = actorFromClaims(ctx.claims, ctx.deps.publicUrl);
    const comment = newReviewComment({
      pullNumber: found.pull.number,
      author: actor,
      path,
      ...(end !== undefined ? { line: end } : {}),
      ...(input.side === "LEFT" || input.side === "RIGHT" ? { side: input.side } : {}),
      ...(start !== undefined ? { startLine: start } : {}),
      ...(input.startSide === "LEFT" || input.startSide === "RIGHT"
        ? { startSide: input.startSide }
        : {}),
      body: String(input.body ?? ""),
      now: ctx.deps.now(),
    });
    await ctx.deps.store.repo(found.key).reviewComments.put(comment, 0);
    await announceReviewComment(
      ctx.deps,
      found.key,
      found.pull,
      actor.login,
      undefined,
      comment.body,
    );

    return {
      thread: threadObject(ctx, found.key, found.pull.number, { root: comment, replies: [] }, true),
      clientMutationId: input.clientMutationId ?? null,
    };
  };

  /** A reply joins its thread's root, exactly as `in_reply_to` does over REST (0100). */
  field(schema, "Mutation", "addPullRequestReviewThreadReply").resolve = async (
    _source,
    args: { input: Record<string, any> },
    context,
  ) => {
    const ctx = context as GraphQLContext;
    const input = args.input;
    const named = await namedThread(ctx, input.pullRequestReviewThreadId);
    const parent = named.root;
    const actor = actorFromClaims(ctx.claims, ctx.deps.publicUrl);
    const comment = newReviewComment({
      pullNumber: parent.pullNumber,
      author: actor,
      path: parent.path,
      parent,
      body: String(input.body ?? ""),
      now: ctx.deps.now(),
    });
    await named.repo.reviewComments.put(comment, 0);

    const pull = await named.repo.pulls.get(String(parent.pullNumber));
    if (pull) {
      await announceReviewComment(
        ctx.deps,
        named.key,
        pull,
        actor.login,
        parent.author.login,
        comment.body,
      );
    }
    return {
      comment: reviewCommentObject(ctx, named.key, comment, parent, true),
      clientMutationId: input.clientMutationId ?? null,
    };
  };
}
