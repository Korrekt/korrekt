import { type GraphQLSchema } from "graphql";

import { field, type GraphQLContext } from "./core";
import { labelConnection } from "./objects/issue";
import { issueConnection, issueObject } from "./objects/issue-connection";
import { mergeState, pullObject } from "./objects/pull";
import { pullConnection } from "./objects/records";
import { ownerObject, type RepoObject } from "./objects/repository";

export function registerRepositoryLists(schema: GraphQLSchema): void {
  field(schema, "Repository", "issues").resolve = (source, args, context) =>
    issueConnection(context as GraphQLContext, source as RepoObject, args);

  field(schema, "Repository", "issue").resolve = async (
    source,
    args: { number: number },
    context,
  ) => {
    const ctx = context as GraphQLContext;
    const repo = source as RepoObject;
    const storeRepo = ctx.deps.store.repo(repo.key);
    const issue = await storeRepo.issues.get(String(args.number));
    // GitHub answers an error, not null, for a number that is not an issue. `gh` prints
    // the error; a null made it print an empty record and exit 0.
    if (!issue) throw new Error(`Could not resolve to an Issue with the number of ${args.number}.`);
    return await issueObject(ctx, repo, issue, storeRepo);
  };

  field(schema, "Repository", "issueOrPullRequest").resolve = async (
    source,
    args: { number: number },
    context,
  ) => {
    const ctx = context as GraphQLContext;
    const repo = source as RepoObject;
    const storeRepo = ctx.deps.store.repo(repo.key);
    const issue = await storeRepo.issues.get(String(args.number));
    if (issue) return await issueObject(ctx, repo, issue, storeRepo);
    // Pull requests share the number sequence and this union is what `gh issue view`
    // asks, so a pull number must resolve as a pull rather than as "not found".
    const pull = await storeRepo.pulls.get(String(args.number));
    if (pull) {
      const object = await pullObject(ctx, repo, pull);
      return { ...object, ...(await mergeState(ctx, repo, pull)) };
    }
    throw new Error(
      `Could not resolve to an issue or pull request with the number of ${args.number}.`,
    );
  };

  field(schema, "Repository", "assignableUsers").resolve = async (
    source,
    args: { first?: number; query?: string | null },
    context,
  ) => {
    const repo = source as RepoObject;
    const ctx = context as GraphQLContext;
    const wanted = args.query?.trim() ?? "";
    // A named login is the case gh asks about; without one, the profiles Korrekt knows
    // about are the only honest list, and an empty connection is a better answer than a
    // guess that would let a typo through.
    const logins = wanted
      ? [wanted]
      : (await ctx.deps.store.users.list())
          .map((user) => user.login)
          .filter((login) => login !== "");
    const nodes = logins.slice(0, args.first ?? 100).map((login) => ownerObject(ctx, login));
    return {
      nodes,
      totalCount: nodes.length,
      pageInfo: { hasNextPage: false, hasPreviousPage: false, endCursor: null, startCursor: null },
    };
  };

  field(schema, "Repository", "labels").resolve = async (
    source,
    args: { first?: number; query?: string | null },
    context,
  ) => {
    const repo = source as RepoObject;
    const ctx = context as GraphQLContext;
    const all = await ctx.deps.store.repo(repo.key).labels.list();
    // gh label list always sends a query, often empty: an empty one means every label, and
    // anything else is a case-insensitive match on the name, which is what GitHub does.
    const wanted = args.query?.trim().toLowerCase() ?? "";
    const filtered = wanted
      ? all.filter(
          (label) =>
            label.name.toLowerCase().includes(wanted) ||
            (label.description ?? "").toLowerCase().includes(wanted),
        )
      : all;
    return labelConnection(ctx, repo.key, filtered, args.first);
  };

  field(schema, "Repository", "pullRequests").resolve = (source, args, context) =>
    pullConnection(context as GraphQLContext, source as RepoObject, args);

  field(schema, "Repository", "pullRequest").resolve = async (
    source,
    args: { number: number },
    context,
  ) => {
    const ctx = context as GraphQLContext;
    const repo = source as RepoObject;
    const storeRepo = ctx.deps.store.repo(repo.key);
    const pull = await storeRepo.pulls.get(String(args.number));
    // GitHub answers an error for a missing pull; a null made `gh pr view` print a
    // zero-valued record and exit 0, which reads as success.
    if (!pull)
      throw new Error(`Could not resolve to a PullRequest with the number of ${args.number}.`);
    const object = await pullObject(ctx, repo, pull);
    return { ...object, ...(await mergeState(ctx, repo, pull)) };
  };
}
