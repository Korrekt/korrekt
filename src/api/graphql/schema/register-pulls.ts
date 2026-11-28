import { type GraphQLSchema } from "graphql";

import { iso, nodeId, numericId } from "../../v3/helpers";
import { field, type GraphQLContext } from "./core";
import {
  commitObject,
  connectionWantsNodes,
  readCommitObject,
  walkPullCommits,
} from "./objects/git";
import { reactionGroups } from "./objects/issue";
import { type PullObject } from "./objects/pull";
import { ownerObject, type RepoObject } from "./objects/repository";

export function registerPulls(schema: GraphQLSchema): void {
  field(schema, "PullRequest", "author").resolve = (source, _args, context) =>
    ownerObject(context as GraphQLContext, (source as PullObject).authorLogin);

  field(schema, "PullRequest", "headRepositoryOwner").resolve = (source, _args, context) =>
    ownerObject(context as GraphQLContext, (source as PullObject).headRepositoryOwnerLogin);

  field(schema, "PullRequest", "headRepository").resolve = (source) => {
    const pull = source as PullObject;
    // A same-repository head is this repository, which is what a record without `headRepo`
    // means; a cross-repository head is the repository the record names.
    return pull.headRepository ?? pull.repository;
  };

  field(schema, "PullRequest", "mergedBy").resolve = (source, _args, context) => {
    const pull = source as PullObject;
    return pull.mergedByLogin ? ownerObject(context as GraphQLContext, pull.mergedByLogin) : null;
  };

  field(schema, "PullRequest", "mergeCommit").resolve = async (source, _args, context) => {
    const pull = source as PullObject;
    // The merge commit is Korrekt's own push (D21), so it is readable here; a record whose
    // object is gone answers null rather than a Commit with a fabricated message.
    if (!pull.mergeCommitOid) return null;
    return (
      (await readCommitObject(context as GraphQLContext, pull.repository, pull.mergeCommitOid)) ??
      null
    );
  };

  field(schema, "PullRequest", "commits").resolve = async (
    source,
    args: { first?: number | null; last?: number | null },
    context,
    info,
  ) => {
    const pull = source as PullObject;
    const ctx = context as GraphQLContext;
    const empty = { nodes: [], totalCount: 0 };
    // A head in another repository is not one of this repository's commits, so the walk
    // below cannot start: `/pulls/:n/commits` refuses for the same reason. An empty
    // connection with a true `totalCount` of 0 beats a fabricated single node.
    if (pull.isCrossRepository) return empty;

    // The record's own count, measured when the head moved, is the `totalCount`: the walk
    // below is then only needed to produce `nodes`. Asked for nothing but the count, this
    // resolver reads no commit at all.
    const measured = pull.commitCount;
    const wantsNodes = connectionWantsNodes(info);
    if (!wantsNodes && measured !== undefined) {
      return { nodes: [], totalCount: measured };
    }

    // Nodes are chronological, as GitHub's are: `commits(last: 1)` is the head, which is
    // the query `gh pr checks` sends. With a stored count, `last: n` can stop after n
    // commits from the head; `first: n` is the oldest n and needs the walk to the base.
    const stopAfter =
      measured !== undefined && args.last != null && wantsNodes
        ? Math.min(measured, args.last)
        : undefined;

    try {
      const walked = await walkPullCommits(ctx, pull, stopAfter);
      const chronological = [...walked].reverse();
      const totalCount = measured ?? walked.length;
      let page = chronological;
      // `last` is taken from what was read, not from the total: with a stored count the
      // walk may have stopped after exactly the newest n commits.
      if (args.last != null)
        page = chronological.slice(Math.max(0, chronological.length - args.last));
      else if (args.first != null) page = chronological.slice(0, args.first);

      return {
        nodes: page.map((commit) => ({
          __typename: "PullRequestCommit",
          commit: commitObject(pull.repository, commit),
        })),
        totalCount,
      };
    } catch {
      return empty;
    }
  };

  field(schema, "PullRequest", "reviews").resolve = async (
    source,
    args: { first?: number; last?: number },
    context,
  ) => {
    const pull = source as PullObject;
    const ctx = context as GraphQLContext;
    const reviews = (await ctx.deps.store.repo(pull.key).reviews.list())
      .filter((review) => review.pullNumber === pull.number)
      .sort((left, right) => left.submittedAt - right.submittedAt);

    const totalCount = reviews.length;
    let page = reviews;
    if (args.last != null) page = reviews.slice(Math.max(0, totalCount - args.last));
    else if (args.first != null) page = reviews.slice(0, args.first);

    return {
      nodes: page.map((review) => ({
        id: nodeId("PullRequestReview", review.id),
        // The number REST prints for the same review, so a comment's `pullRequestReview`
        // and this row agree on the id a client keeps.
        databaseId: numericId(review.id),
        author: ownerObject(ctx, review.author.login),
        authorAssociation: "MEMBER",
        submittedAt: iso(review.submittedAt),
        body: review.body,
        state:
          review.dismissedAt !== undefined
            ? "DISMISSED"
            : review.state === "approved"
              ? "APPROVED"
              : review.state === "changes_requested"
                ? "CHANGES_REQUESTED"
                : "COMMENTED",
        // The object is read by the `commit` field resolver, and only when it is selected:
        // a review list must not pay one commit read per review.
        commitSha: review.commitId,
        repository: pull.repository,
        reactionGroups: [],
      })),
      totalCount,
      pageInfo: {
        hasNextPage: false,
        hasPreviousPage: false,
        endCursor: null,
        startCursor: null,
      },
    };
  };

  field(schema, "PullRequestReview", "commit").resolve = async (source, _args, context) => {
    const review = source as { commitSha?: string; repository?: RepoObject };
    if (!review.commitSha || !review.repository) return null;
    return (
      (await readCommitObject(context as GraphQLContext, review.repository, review.commitSha)) ??
      null
    );
  };

  const reviewsResolver = field(schema, "PullRequest", "reviews").resolve;
  field(schema, "PullRequest", "latestReviews").resolve = (source, args, context, info) =>
    reviewsResolver
      ? reviewsResolver(source, { first: (args as { first?: number }).first }, context, info)
      : {
          nodes: [],
          totalCount: 0,
          pageInfo: {
            hasNextPage: false,
            hasPreviousPage: false,
            endCursor: null,
            startCursor: null,
          },
        };

  field(schema, "PullRequest", "baseRef").resolve = (source) => {
    const pull = source as PullObject;
    return {
      __typename: "Ref",
      id: nodeId("Ref", `${pull.key}:refs/heads/${pull.baseRefName}`),
      name: pull.baseRefName,
      prefix: "refs/heads/",
      // The oid the record holds; `Ref.target` reads the commit when the field is asked
      // for, so a pull list that only wants ref names pays nothing.
      targetSha: pull.baseSha,
      repository: pull.repository,
    };
  };

  field(schema, "PullRequest", "headRef").resolve = (source) => {
    const pull = source as PullObject;
    return {
      __typename: "Ref",
      id: nodeId("Ref", `${pull.key}:refs/heads/${pull.headRefName}`),
      name: pull.headRefName,
      prefix: "refs/heads/",
      targetSha: pull.headSha,
      repository: pull.repository,
    };
  };
}
