import { type GraphQLSchema } from "graphql";

import { canWrite } from "../../v3/helpers";
import { contextAccess, decodeNode, field, requireWrite, type GraphQLContext } from "./core";
import { issueObject } from "./objects/issue-connection";
import { pullObject } from "./objects/pull";
import {
  findIssueAsync,
  findPullAsync,
  labelNamesFromIds,
  loginsFromIds,
  mutateIssueRecord,
  mutatePullRecord,
} from "./objects/records";
import { repoObject } from "./objects/repository";

export function registerLabelableMutations(schema: GraphQLSchema): void {
  /**
   * A lockable is an issue or a pull request, told apart by the node id's kind. Both are
   * written through the store, and neither invents a number: the record already exists.
   */
  const setLockable = async (ctx: GraphQLContext, id: string, locked: boolean) => {
    const decoded = decodeNode(id);
    if (!decoded || (decoded.kind !== "Issue" && decoded.kind !== "PullRequest")) {
      throw new Error("Not Found");
    }
    const separator = decoded.rest.lastIndexOf("#");
    if (separator === -1) throw new Error("Not Found");
    const key = decoded.rest.slice(0, separator);
    const number = Number(decoded.rest.slice(separator + 1));
    if (!Number.isInteger(number)) throw new Error("Not Found");
    if (!canWrite(await contextAccess(ctx), key)) throw new Error("Not Found");

    const storeRepo = ctx.deps.store.repo(key);
    const now = ctx.deps.now();
    const meta = await ctx.deps.store.repositories.get(key);
    if (!meta) throw new Error("Not Found");
    const repo = await repoObject(ctx, meta, { defaultBranch: meta.defaultBranch });

    if (decoded.kind === "Issue") {
      const updated = await mutateIssueRecord(storeRepo, number, (issue) => ({
        ...issue,
        locked,
        updatedAt: now,
      }));
      if (!updated) throw new Error("Not Found");
      return issueObject(ctx, repo, updated, storeRepo);
    }

    const pull = (await storeRepo.pulls.list()).find((entry) => entry.number === number);
    if (!pull) throw new Error("Not Found");
    await storeRepo.pulls.put(
      { ...pull, locked, version: pull.version + 1, updatedAt: now },
      pull.version,
    );
    const stored = (await storeRepo.pulls.list()).find((entry) => entry.number === number);
    if (!stored) throw new Error("Not Found");
    return pullObject(ctx, repo, stored);
  };

  /**
   * `gh issue lock` and `gh pr lock` speak GraphQL, not the REST lock route. One resolver
   * handles both, because "lockable" is exactly the distinction the CLI makes.
   */
  field(schema, "Mutation", "lockLockable").resolve = async (
    _source,
    args: { input: Record<string, any> },
    context,
  ) => {
    const ctx = context as GraphQLContext;
    const locked = await setLockable(ctx, String(args.input.lockableId ?? ""), true);
    return { lockedRecord: locked, clientMutationId: args.input.clientMutationId ?? null };
  };

  field(schema, "Mutation", "unlockLockable").resolve = async (
    _source,
    args: { input: Record<string, any> },
    context,
  ) => {
    const ctx = context as GraphQLContext;
    const unlocked = await setLockable(ctx, String(args.input.lockableId ?? ""), false);
    return { unlockedRecord: unlocked, clientMutationId: args.input.clientMutationId ?? null };
  };

  const mutateLabels = async (
    ctx: GraphQLContext,
    labelableId: string,
    labelIds: string[],
    mode: "add" | "remove",
  ) => {
    const found = await findIssueAsync(ctx, labelableId);
    if (found) {
      await requireWrite(ctx, found.key);
      const repo = ctx.deps.store.repo(found.key);
      const names = await labelNamesFromIds(ctx, found.key, labelIds);
      const updated = await mutateIssueRecord(repo, found.issue.number, (issue) => ({
        ...issue,
        labels:
          mode === "add"
            ? [...new Set([...issue.labels, ...names])]
            : issue.labels.filter((name) => !names.includes(name)),
        updatedAt: ctx.deps.now(),
      }));
      if (!updated) throw new Error("Not Found");
      return issueObject(ctx, found.repo, updated, repo);
    }

    // The id decodes to a PullRequest: a pull is labelable through the same mutation, which
    // is what gh uses for `gh pr edit --add-label` after its updatePullRequest call.
    const pull = await findPullAsync(ctx, labelableId);
    if (!pull) throw new Error("Not Found");
    await requireWrite(ctx, pull.key);
    const repo = ctx.deps.store.repo(pull.key);
    const names = await labelNamesFromIds(ctx, pull.key, labelIds);
    const updated = await mutatePullRecord(repo, pull.pull.number, (record) => ({
      ...record,
      labels:
        mode === "add"
          ? [...new Set([...(record.labels ?? []), ...names])]
          : (record.labels ?? []).filter((name) => !names.includes(name)),
      updatedAt: ctx.deps.now(),
    }));
    if (!updated) throw new Error("Not Found");
    return pullObject(ctx, pull.repo, updated);
  };

  field(schema, "Mutation", "addLabelsToLabelable").resolve = async (
    _source,
    args: { input: Record<string, any> },
    context,
  ) => {
    const ctx = context as GraphQLContext;
    const labelable = await mutateLabels(
      ctx,
      String(args.input.labelableId ?? ""),
      Array.isArray(args.input.labelIds) ? args.input.labelIds : [],
      "add",
    );
    return { labelable, clientMutationId: args.input.clientMutationId ?? null };
  };

  field(schema, "Mutation", "removeLabelsFromLabelable").resolve = async (
    _source,
    args: { input: Record<string, any> },
    context,
  ) => {
    const ctx = context as GraphQLContext;
    const labelable = await mutateLabels(
      ctx,
      String(args.input.labelableId ?? ""),
      Array.isArray(args.input.labelIds) ? args.input.labelIds : [],
      "remove",
    );
    return { labelable, clientMutationId: args.input.clientMutationId ?? null };
  };

  const mutateAssignees = async (
    ctx: GraphQLContext,
    assignableId: string,
    assigneeIds: string[],
    mode: "add" | "remove",
  ) => {
    const found = await findIssueAsync(ctx, assignableId);
    if (found) {
      await requireWrite(ctx, found.key);
      const repo = ctx.deps.store.repo(found.key);
      const logins = loginsFromIds(assigneeIds);
      const updated = await mutateIssueRecord(repo, found.issue.number, (issue) => ({
        ...issue,
        assignees:
          mode === "add"
            ? [...new Set([...issue.assignees, ...logins])]
            : issue.assignees.filter((login) => !logins.includes(login)),
        updatedAt: ctx.deps.now(),
      }));
      if (!updated) throw new Error("Not Found");
      return issueObject(ctx, found.repo, updated, repo);
    }

    const pull = await findPullAsync(ctx, assignableId);
    if (!pull) throw new Error("Not Found");
    await requireWrite(ctx, pull.key);
    const repo = ctx.deps.store.repo(pull.key);
    const logins = loginsFromIds(assigneeIds);
    const updated = await mutatePullRecord(repo, pull.pull.number, (record) => ({
      ...record,
      assignees:
        mode === "add"
          ? [...new Set([...(record.assignees ?? []), ...logins])]
          : (record.assignees ?? []).filter((login) => !logins.includes(login)),
      updatedAt: ctx.deps.now(),
    }));
    if (!updated) throw new Error("Not Found");
    return pullObject(ctx, pull.repo, updated);
  };

  field(schema, "Mutation", "addAssigneesToAssignable").resolve = async (
    _source,
    args: { input: Record<string, any> },
    context,
  ) => {
    const ctx = context as GraphQLContext;
    const assignable = await mutateAssignees(
      ctx,
      String(args.input.assignableId ?? ""),
      Array.isArray(args.input.assigneeIds) ? args.input.assigneeIds : [],
      "add",
    );
    return { assignable, clientMutationId: args.input.clientMutationId ?? null };
  };

  field(schema, "Mutation", "removeAssigneesFromAssignable").resolve = async (
    _source,
    args: { input: Record<string, any> },
    context,
  ) => {
    const ctx = context as GraphQLContext;
    const assignable = await mutateAssignees(
      ctx,
      String(args.input.assignableId ?? ""),
      Array.isArray(args.input.assigneeIds) ? args.input.assigneeIds : [],
      "remove",
    );
    return { assignable, clientMutationId: args.input.clientMutationId ?? null };
  };
}
