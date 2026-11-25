import { type GraphQLSchema } from "graphql";

import { type ReviewRecord } from "../../../store/types";
import { actorFromClaims, commitMessage, iso, nodeId } from "../../v3/helpers";
import { mergePullRequest } from "../../v3/pulls";
import { field, type GraphQLContext } from "./core";
import { reactionGroups } from "./objects/issue";
import { branchShaFor, pullObject } from "./objects/pull";
import {
  findPullAsync,
  labelNamesFromIds,
  loginsFromIds,
  mutatePullRecord,
} from "./objects/records";
import { ownerObject } from "./objects/repository";

export function registerPullReviewMutations(schema: GraphQLSchema): void {
  /**
   * One merge implementation, one set of gates. This used to re-implement the checks —
   * approvals were copied, required status checks were not — which is precisely how a
   * GraphQL caller gets to bypass a rule the REST caller cannot. It now calls the same
   * `mergePullRequest` the REST route and the merge queue use.
   */
  field(schema, "Mutation", "mergePullRequest").resolve = async (
    _source,
    args: { input: Record<string, any> },
    context,
  ) => {
    const ctx = context as GraphQLContext;
    const input = args.input;
    const found = await findPullAsync(ctx, String(input.pullRequestId ?? ""));
    if (!found) throw new Error("Not Found");

    const method = String(input.mergeMethod ?? "SQUASH");
    if (method !== "SQUASH") throw new Error("Korrekt supports squash merges only");

    const outcome = await mergePullRequest(
      ctx.deps,
      found.key,
      found.pull,
      actorFromClaims(ctx.claims, ctx.deps.publicUrl),
      {
        ...(input.expectedHeadOid ? { expectedHeadSha: String(input.expectedHeadOid) } : {}),
        ...(input.commitHeadline ? { commitTitle: String(input.commitHeadline) } : {}),
        ...(input.commitBody ? { commitMessage: String(input.commitBody) } : {}),
      },
    );
    if (!outcome.ok) throw new Error(outcome.message);

    return {
      pullRequest: await pullObject(ctx, found.repo, outcome.pull),
      clientMutationId: input.clientMutationId ?? null,
    };
  };

  field(schema, "Mutation", "requestReviews").resolve = async (
    _source,
    args: { input: Record<string, any> },
    context,
  ) => {
    const ctx = context as GraphQLContext;
    const found = await findPullAsync(ctx, String(args.input.pullRequestId ?? ""));
    if (!found) throw new Error("Not Found");
    return {
      pullRequest: await pullObject(ctx, found.repo, found.pull),
      clientMutationId: args.input.clientMutationId ?? null,
    };
  };

  field(schema, "Mutation", "updatePullRequest").resolve = async (
    _source,
    args: { input: Record<string, any> },
    context,
  ) => {
    const ctx = context as GraphQLContext;
    const input = args.input;
    const found = await findPullAsync(ctx, String(input.pullRequestId ?? ""));
    if (!found) throw new Error("Not Found");
    const repo = ctx.deps.store.repo(found.key);
    const newBase = typeof input.baseRefName === "string" ? input.baseRefName : found.pull.baseRef;
    const baseSha =
      newBase !== found.pull.baseRef
        ? await branchShaFor(ctx, found.key, newBase)
        : found.pull.baseSha;
    if (!baseSha) throw new Error("The base branch does not exist");
    const updated = await mutatePullRecord(repo, found.pull.number, async (pull) => ({
      ...pull,
      title: typeof input.title === "string" ? input.title : pull.title,
      body: typeof input.body === "string" ? input.body : pull.body,
      baseRef: newBase,
      baseSha,
      ...(Array.isArray(input.assigneeIds)
        ? { assignees: loginsFromIds(input.assigneeIds.map(String)) }
        : {}),
      ...(Array.isArray(input.labelIds)
        ? { labels: await labelNamesFromIds(ctx, found.key, input.labelIds.map(String)) }
        : {}),
      updatedAt: ctx.deps.now(),
    }));
    if (!updated) throw new Error("Not Found");
    return {
      pullRequest: await pullObject(ctx, found.repo, updated),
      clientMutationId: input.clientMutationId ?? null,
    };
  };

  field(schema, "Mutation", "addPullRequestReview").resolve = async (
    _source,
    args: { input: Record<string, any> },
    context,
  ) => {
    const ctx = context as GraphQLContext;
    const input = args.input;
    const found = await findPullAsync(ctx, String(input.pullRequestId ?? ""));
    if (!found) throw new Error("Not Found");
    const repo = ctx.deps.store.repo(found.key);
    const actor = actorFromClaims(ctx.claims, ctx.deps.publicUrl);
    const state =
      input.event === "APPROVE"
        ? "approved"
        : input.event === "REQUEST_CHANGES"
          ? "changes_requested"
          : "commented";
    const now = ctx.deps.now();
    const review: ReviewRecord = {
      id: crypto.randomUUID(),
      version: 1,
      pullNumber: found.pull.number,
      author: actor,
      state,
      body: String(input.body ?? ""),
      commitId: found.pull.headSha,
      submittedAt: now,
    };
    await repo.reviews.put(review, 0);

    if (Array.isArray(input.comments)) {
      for (const comment of input.comments) {
        if (!comment || typeof comment.path !== "string" || typeof comment.body !== "string")
          continue;
        await repo.reviewComments.put(
          {
            id: crypto.randomUUID(),
            version: 1,
            pullNumber: found.pull.number,
            reviewId: review.id,
            author: actor,
            path: comment.path,
            ...(typeof comment.line === "number" ? { line: comment.line } : {}),
            ...(comment.side === "LEFT" || comment.side === "RIGHT" ? { side: comment.side } : {}),
            body: comment.body,
            createdAt: now,
          },
          0,
        );
      }
    }

    return {
      pullRequestReview: {
        id: nodeId("PullRequestReview", review.id),
        author: ownerObject(ctx, actor.login),
        authorAssociation: "MEMBER",
        submittedAt: iso(now),
        body: review.body,
        state:
          state === "approved"
            ? "APPROVED"
            : state === "changes_requested"
              ? "CHANGES_REQUESTED"
              : "COMMENTED",
        commitSha: review.commitId,
        repository: found.repo,
        reactionGroups: [],
      },
      clientMutationId: input.clientMutationId ?? null,
    };
  };

  field(schema, "Mutation", "addPullRequestReviewComment").resolve = async (
    _source,
    args: { input: Record<string, any> },
    context,
  ) => {
    const ctx = context as GraphQLContext;
    const input = args.input;
    const found = await findPullAsync(ctx, String(input.pullRequestId ?? ""));
    if (!found) throw new Error("Not Found");
    const actor = actorFromClaims(ctx.claims, ctx.deps.publicUrl);
    const comment = {
      id: crypto.randomUUID(),
      version: 1,
      pullNumber: found.pull.number,
      author: actor,
      path: String(input.path ?? ""),
      ...(typeof input.line === "number" ? { line: input.line } : {}),
      ...(input.side === "LEFT" || input.side === "RIGHT" ? { side: input.side } : {}),
      body: String(input.body ?? ""),
      createdAt: ctx.deps.now(),
    };
    await ctx.deps.store.repo(found.key).reviewComments.put(comment, 0);
    return {
      comment: {
        id: nodeId("PullRequestReviewComment", comment.id),
        url: `${ctx.deps.publicUrl}/${found.key}/pull/${found.pull.number}`,
        body: comment.body,
        path: comment.path,
        ...(comment.line !== undefined ? { line: comment.line } : {}),
        ...(comment.side ? { side: comment.side } : {}),
        author: ownerObject(ctx, actor.login),
        createdAt: iso(comment.createdAt),
      },
      clientMutationId: input.clientMutationId ?? null,
    };
  };
}
