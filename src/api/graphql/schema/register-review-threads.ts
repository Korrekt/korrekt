import { type GraphQLSchema } from "graphql";

import { canWrite } from "../../v3/helpers";
import { threadsOf } from "../../v3/pulls/threads";
import { contextAccess, field, type GraphQLContext } from "./core";
import { type PullObject } from "./objects/pull";
import {
  reviewCommentConnection,
  threadConnection,
  type ReviewThreadObject,
} from "./objects/review-thread";

/**
 * The pull's review conversations (0100).
 *
 * The thread list is built from Korrekt's own model — roots and the replies that name them
 * — rather than from a second table, so resolving a thread through this API and reading it
 * through REST are the same rows. The viewer's controls come from the writer rule the REST
 * route enforces, resolved once for the whole connection.
 */
export function registerReviewThreads(schema: GraphQLSchema): void {
  field(schema, "PullRequest", "reviewThreads").resolve = async (
    source,
    args: { first?: number | null; after?: string | null },
    context,
  ) => {
    const pull = source as PullObject;
    const ctx = context as GraphQLContext;
    const comments = (await ctx.deps.store.repo(pull.key).reviewComments.list()).filter(
      (comment) => comment.pullNumber === pull.number,
    );
    const viewerCanWrite = canWrite(await contextAccess(ctx), pull.key);
    return threadConnection(ctx, pull.key, pull.number, threadsOf(comments), viewerCanWrite, args);
  };

  field(schema, "PullRequestReviewThread", "comments").resolve = (
    source,
    args: { first?: number | null; after?: string | null },
    context,
  ) => {
    const thread = source as ReviewThreadObject;
    return reviewCommentConnection(
      context as GraphQLContext,
      thread.key,
      thread.members,
      thread.root,
      args,
      thread.viewerCanWrite,
    );
  };
}
