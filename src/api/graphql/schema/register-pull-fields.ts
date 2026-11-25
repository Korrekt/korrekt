import { type GraphQLSchema } from "graphql";

import { renderChanges } from "../../v3/diffs";
import { nodeId } from "../../v3/helpers";
import { field, offsetOf, type GraphQLContext } from "./core";
import { changeTypeOf } from "./objects/git";
import {
  commentConnection,
  labelConnection,
  projectCardsFor,
  reactionGroups,
  userConnection,
} from "./objects/issue";
import { type PullObject } from "./objects/pull";
import { ownerObject } from "./objects/repository";

export function registerPullFields(schema: GraphQLSchema): void {
  /**
   * A pull's labels are read off the record and joined through the repository's label
   * bucket, exactly as an issue's are. The empty answer is then "nothing on the record",
   * not a constant that would keep saying so after the write path starts storing them.
   */
  const pullLabels = async (ctx: GraphQLContext, pull: PullObject) => {
    const storeRepo = ctx.deps.store.repo(pull.key);
    const record = await storeRepo.pulls.get(String(pull.number));
    const names = (record as { labels?: string[] } | undefined)?.labels ?? [];
    return Promise.all(
      names.map(
        async (name) =>
          (await storeRepo.labels.get(name)) ?? {
            id: name,
            name,
            color: "ededed",
            description: "",
            version: 1,
          },
      ),
    );
  };

  field(schema, "PullRequest", "reviewRequests").resolve = async (source, _args, context) => {
    const pull = source as PullObject;
    const ctx = context as GraphQLContext;
    const record = await ctx.deps.store.repo(pull.key).pulls.get(String(pull.number));
    const logins = record?.requestedReviewers ?? [];
    const teams = record?.requestedTeams ?? [];
    const nodes = [
      ...logins.map((login) => ({
        // A reviewer is a person, even when the login also names a group (D32 routing).
        requestedReviewer: { __typename: "User", id: nodeId("User", login), login, name: login },
      })),
      ...teams.map((id) => {
        const [owner = id, slug = id] = id.split("/");
        return {
          requestedReviewer: {
            __typename: "Team",
            organization: { ...ownerObject(ctx, owner), __typename: "Organization" },
            name: slug,
            slug,
          },
        };
      }),
    ];
    return { nodes, totalCount: nodes.length };
  };

  field(schema, "PullRequest", "assignees").resolve = async (source, _args, context) => {
    const pull = source as PullObject;
    const ctx = context as GraphQLContext;
    const record = await ctx.deps.store.repo(pull.key).pulls.get(String(pull.number));
    // The REST pull JSON answers `[]` here too: a record that names assignees wins, and
    // otherwise the people the pull does name are the reviewers it is waiting on.
    const assignees = (record as { assignees?: string[] } | undefined)?.assignees;
    return userConnection(assignees ?? record?.requestedReviewers ?? []);
  };

  field(schema, "PullRequest", "labels").resolve = async (
    source,
    args: { first?: number },
    context,
  ) => {
    const pull = source as PullObject;
    const ctx = context as GraphQLContext;
    return labelConnection(ctx, pull.key, await pullLabels(ctx, pull), args.first);
  };

  field(schema, "PullRequest", "comments").resolve = async (
    source,
    args: { first?: number; last?: number },
    context,
  ) => {
    const pull = source as PullObject;
    const ctx = context as GraphQLContext;
    const comments = (await ctx.deps.store.repo(pull.key).comments.list())
      .filter((comment) => comment.subjectType === "pull" && comment.subjectNumber === pull.number)
      .sort((left, right) => left.createdAt - right.createdAt);
    return commentConnection(ctx, pull.key, comments, args);
  };
  field(schema, "PullRequest", "reactionGroups").resolve = (source, _args, context) => {
    const pull = source as PullObject;
    return reactionGroups(context as GraphQLContext, pull.key, "issue", pull.number);
  };
  field(schema, "PullRequest", "projectCards").resolve = (source, _args, context) => {
    const pull = source as PullObject;
    return projectCardsFor(context as GraphQLContext, pull.key, "pull", pull.number);
  };
  const emptyProjectItems = () => ({
    nodes: [],
    totalCount: 0,
    pageInfo: { hasNextPage: false, hasPreviousPage: false, endCursor: null, startCursor: null },
  });
  field(schema, "PullRequest", "projectItems").resolve = emptyProjectItems;
  field(schema, "Issue", "projectItems").resolve = emptyProjectItems;
  field(schema, "PullRequest", "milestone").resolve = () => null;
  field(schema, "PullRequest", "autoMergeRequest").resolve = () => null;
  field(schema, "PullRequest", "editor").resolve = () => null;

  field(schema, "PullRequest", "files").resolve = async (
    source,
    args: { first?: number | null; after?: string | null },
    context,
  ) => {
    const pull = source as PullObject;
    const ctx = context as GraphQLContext;
    const empty = {
      nodes: [],
      totalCount: 0,
      pageInfo: { hasNextPage: false, hasPreviousPage: false, endCursor: null, startCursor: null },
    };
    // A head in another repository cannot be diffed here: its base commit is not in this
    // repository's object store, the same reason a cross-repository merge is refused. An
    // empty list with that reason in the hand-off beats inventing a diff.
    if (pull.isCrossRepository) return empty;

    try {
      const bases = await ctx.deps.enroute.findMergeBases(
        pull.repository.key,
        pull.headSha,
        pull.baseSha,
      );
      const base = bases.baseCommitIds[0] ?? pull.baseSha;
      const diff = await ctx.deps.enroute.diffCommit(pull.repository.key, pull.headSha, base);
      // The same renderer `GET /pulls/:n/files` counts with, so the numbers here and there
      // are the same numbers and not two implementations that drift (D8's argument).
      const rendered = await renderChanges(ctx.deps, pull.repository.key, diff.changes);
      const first = Math.min(100, Math.max(1, args.first ?? 100));
      const offset = offsetOf(args.after);
      const nodes = diff.changes.slice(offset, offset + first).map((change, index) => {
        const stat = rendered.stats[offset + index];
        return {
          __typename: "PullRequestChangedFile",
          path: change.path,
          changeType: changeTypeOf(change),
          // `renderChanges` stops at a file and a byte budget. Past that point the file was
          // not measured, and null says so where REST's `?? 0` would report a zero it never
          // looked at.
          additions: stat ? stat.additions : null,
          deletions: stat ? stat.deletions : null,
          changes: stat ? stat.additions + stat.deletions : null,
        };
      });
      return {
        nodes,
        totalCount: diff.changes.length,
        pageInfo: {
          hasNextPage: offset + first < diff.changes.length,
          hasPreviousPage: offset > 0,
          endCursor: nodes.length === first ? String(offset + first) : null,
          startCursor: offset > 0 ? String(offset) : null,
        },
      };
    } catch {
      return empty;
    }
  };
}
