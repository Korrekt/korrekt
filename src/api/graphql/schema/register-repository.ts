import { type GraphQLSchema } from "graphql";

import { nodeId } from "../../v3/helpers";
import { field, type GraphQLContext } from "./core";
import {
  readCommitObject,
  resolveExpression,
  treeObject,
  type CommitObject,
  type GitActorObject,
  type TreeObject,
} from "./objects/git";
import { ownerObject, type RepoObject } from "./objects/repository";

export function registerRepository(schema: GraphQLSchema): void {
  // No fork network (0049), so a repository never has a parent. The field stays because it is
  // part of the schema a client asks for; a wrong answer would be worse than none.
  field(schema, "Repository", "parent").resolve = () => null;

  field(schema, "Repository", "owner").resolve = (source, _args, context) => {
    const repo = source as RepoObject;
    return ownerObject(context as GraphQLContext, repo.ownerLogin);
  };

  field(schema, "Repository", "defaultBranchRef").resolve = async (source, _args, context) => {
    const repo = source as RepoObject;
    const ctx = context as GraphQLContext;
    // Resolved here rather than in `repoObject`: a list of repositories must not pay a
    // `ListRefs` and a commit read per row, and this resolver only runs when the field is
    // selected. An unborn branch keeps the ref it names and answers `target: null`.
    const { refs } = await ctx.deps.enroute.listRefs(repo.key, [
      `refs/heads/${repo.defaultBranch}`,
    ]);
    const tip = refs.find((candidate) => candidate.name === `refs/heads/${repo.defaultBranch}`);
    return {
      id: nodeId("Ref", `${repo.key}:${repo.defaultBranch}`),
      name: repo.defaultBranch,
      prefix: "refs/heads/",
      targetSha: tip?.objectId ?? null,
      repository: repo,
    };
  };

  field(schema, "Repository", "object").resolve = (
    source,
    args: { expression: string },
    context,
  ) => {
    const repo = source as RepoObject;
    return resolveExpression(context as GraphQLContext, repo, args.expression);
  };

  field(schema, "Ref", "target").resolve = async (source, _args, context) => {
    const ref = source as { targetSha?: string | null; repository?: RepoObject };
    if (!ref.targetSha || !ref.repository) return null;
    // A head in another repository names a commit this repository cannot read, and that
    // answers null: the ref is real, the object behind it is not here.
    return (
      (await readCommitObject(context as GraphQLContext, ref.repository, ref.targetSha)) ?? null
    );
  };

  field(schema, "Commit", "tree").resolve = (source) => {
    const commit = source as CommitObject;
    return treeObject(commit.repository, commit.treeOid, commit.oid);
  };

  field(schema, "Commit", "parents").resolve = async (
    source,
    args: { first?: number | null },
    context,
  ) => {
    const commit = source as CommitObject;
    const ctx = context as GraphQLContext;
    const first = Math.min(50, Math.max(1, args.first ?? 10));
    // One read per parent, only when the connection was asked for: the parent ids are
    // already on the commit, but `Commit.message` needs the object itself.
    const nodes = [];
    for (const parentId of commit.parentIds.slice(0, first)) {
      nodes.push((await readCommitObject(ctx, commit.repository, parentId)) ?? null);
    }
    return {
      nodes,
      totalCount: commit.parentIds.length,
      pageInfo: {
        hasNextPage: commit.parentIds.length > first,
        hasPreviousPage: false,
        endCursor: null,
        startCursor: null,
      },
    };
  };

  field(schema, "Commit", "authors").resolve = (source, args: { first?: number | null }) => {
    const commit = source as CommitObject;
    // Only the author is decoded by the substrate; co-author trailers live in the message
    // body and are not counted as authors here, rather than parsed into a guess.
    return { nodes: args.first === 0 ? [] : [commit.author], totalCount: 1 };
  };

  field(schema, "GitActor", "user").resolve = (source, _args, context) => {
    const actor = source as GitActorObject;
    // Mirrors REST's `author`/`committer`: the e-mail's local part names the account. There
    // is no user table to look an address up in (D3), so this is the same inference in both.
    return actor.login ? ownerObject(context as GraphQLContext, actor.login) : null;
  };

  field(schema, "Tree", "entries").resolve = async (source, _args, context) => {
    const tree = source as TreeObject;
    const ctx = context as GraphQLContext;
    try {
      const listing = await ctx.deps.enroute.listTree(tree.repository.key, tree.treeId);
      // `ListTree` names every path under the tree from its root, so one level is the
      // selection of paths with no separator left in them.
      const entries = listing.entries.filter((entry) => !entry.path.includes("/"));
      return entries.map((entry) => ({
        __typename: "TreeEntry",
        name: entry.path,
        path: entry.path,
        type: entry.kind,
        oid: entry.objectId,
        // `mode` and `object` are absent on purpose: `ListTree` carries no mode, and an
        // object per entry would be a read per entry the caller did not ask for.
        mode: null,
        object: null,
      }));
    } catch {
      return null;
    }
  };

  field(schema, "Ref", "branchProtectionRule").resolve = async (source, _args, context) => {
    const ref = source as { name: string; repository: RepoObject };
    const ctx = context as GraphQLContext;
    const refname = `refs/heads/${ref.name}`;
    const rule = (await ctx.deps.store.repo(ref.repository.key).protections.list()).find(
      (candidate) =>
        candidate.pattern.endsWith("*")
          ? refname.startsWith(candidate.pattern.slice(0, -1))
          : candidate.pattern === refname,
    );
    if (!rule) return null;
    return {
      requiresStrictStatusChecks: rule.requireUpToDate,
      requiresApprovingReviews: rule.requiredApprovals > 0,
      requiredApprovingReviewCount: rule.requiredApprovals,
    };
  };
}
