import { type GraphQLSchema } from "graphql";

import { field, type GraphQLContext } from "./core";
import {
  commentConnection,
  labelConnection,
  milestoneObject,
  projectCardsFor,
  reactionGroups,
  userConnection,
  type CommentObject,
  type IssueObject,
} from "./objects/issue";
import { ownerObject } from "./objects/repository";

export function registerIssues(schema: GraphQLSchema): void {
  field(schema, "Issue", "author").resolve = (source, _args, context) =>
    ownerObject(context as GraphQLContext, (source as IssueObject).authorLogin);

  field(schema, "Issue", "assignees").resolve = (source) =>
    userConnection((source as IssueObject).assignees);

  field(schema, "Issue", "labels").resolve = (source, args: { first?: number }, context) => {
    const issue = source as IssueObject;
    return labelConnection(context as GraphQLContext, issue.key, issue.labels, args.first);
  };

  field(schema, "Issue", "milestone").resolve = async (source, _args, context) => {
    const issue = source as IssueObject;
    const ctx = context as GraphQLContext;
    if (issue.milestoneNumber === undefined) return null;
    const milestone = await ctx.deps.store
      .repo(issue.key)
      .milestones.get(String(issue.milestoneNumber));
    if (!milestone) return null;
    return milestoneObject(ctx, issue.key, milestone);
  };

  field(schema, "Issue", "comments").resolve = async (
    source,
    args: { first?: number; last?: number },
    context,
  ) => {
    const issue = source as IssueObject;
    const ctx = context as GraphQLContext;
    const comments = (await ctx.deps.store.repo(issue.key).comments.list())
      .filter(
        (comment) => comment.subjectType === "issue" && comment.subjectNumber === issue.number,
      )
      .sort((left, right) => left.createdAt - right.createdAt);
    return commentConnection(ctx, issue.key, comments, args);
  };

  field(schema, "Issue", "projectCards").resolve = (source, _args, context) => {
    const issue = source as IssueObject;
    return projectCardsFor(context as GraphQLContext, issue.key, "issue", issue.number);
  };
  field(schema, "Issue", "reactionGroups").resolve = (source, _args, context) => {
    const issue = source as IssueObject;
    return reactionGroups(context as GraphQLContext, issue.key, "issue", issue.number);
  };
  field(schema, "Issue", "editor").resolve = () => null;
  field(schema, "Issue", "isPinned").resolve = () => false;
  field(schema, "Issue", "includesCreatedEdit").resolve = () => false;
  field(schema, "Issue", "viewerDidAuthor").resolve = (source, _args, context) =>
    (source as IssueObject).authorLogin === (context as GraphQLContext).claims.login;

  field(schema, "ReactionGroup", "reactors").resolve = (
    source,
    args: { first?: number | null },
  ) => {
    const reactors = (source as { reactors: { nodes: unknown[]; totalCount: number } }).reactors;
    // Ten is GitHub's default page for reactors, which is the page the extension asks for.
    const first = Math.min(100, Math.max(0, args.first ?? 10));
    return { nodes: reactors.nodes.slice(0, first), totalCount: reactors.totalCount };
  };
  field(schema, "IssueComment", "author").resolve = (source, _args, context) =>
    ownerObject(context as GraphQLContext, (source as CommentObject).authorLogin);
  field(schema, "IssueComment", "authorAssociation").resolve = () => "MEMBER";
  field(schema, "IssueComment", "viewerDidAuthor").resolve = (source, _args, context) =>
    (source as CommentObject).authorLogin === (context as GraphQLContext).claims.login;
  field(schema, "IssueComment", "includesCreatedEdit").resolve = () => false;
  field(schema, "IssueComment", "isMinimized").resolve = () => false;
  field(schema, "IssueComment", "minimizedReason").resolve = () => null;
  field(schema, "IssueComment", "reactionGroups").resolve = (source, _args, context) => {
    const comment = source as CommentObject;
    return reactionGroups(
      context as GraphQLContext,
      comment.key,
      "comment",
      undefined,
      comment.commentId,
    );
  };
}
