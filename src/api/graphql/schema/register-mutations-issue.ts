import { type GraphQLSchema } from "graphql";

import { notify } from "../../../policy/notifications";
import { type IssueRecord, type IssueStatus } from "../../../store/types";
import { actorFromClaims, canWrite, htmlUrl } from "../../v3/helpers";
import { statusDetail } from "../../v3/issues/fields";
import { contextAccess, field, requireWrite, type GraphQLContext } from "./core";
import { commentObject } from "./objects/issue";
import { issueObject } from "./objects/issue-connection";
import {
  findIssueAsync,
  labelNamesFromIds,
  loginsFromIds,
  milestoneFromId,
  mutateIssueRecord,
} from "./objects/records";
import { repoObject, repositoryFromNode } from "./objects/repository";

export function registerIssueMutations(schema: GraphQLSchema): void {
  field(schema, "Mutation", "createIssue").resolve = async (
    _source,
    args: { input: Record<string, any> },
    context,
  ) => {
    const ctx = context as GraphQLContext;
    const input = args.input;
    const repo = await repositoryFromNode(ctx, String(input.repositoryId ?? ""));
    if (!repo || !canWrite(await contextAccess(ctx), repo.key)) throw new Error("Not Found");

    const storeRepo = ctx.deps.store.repo(repo.key);
    const actor = actorFromClaims(ctx.claims, ctx.deps.publicUrl);
    const number = await storeRepo.allocate("issue");
    const now = ctx.deps.now();
    const issue: IssueRecord = {
      id: String(number),
      version: 1,
      number,
      title: String(input.title ?? ""),
      body: String(input.body ?? ""),
      state: "open",
      locked: false,
      author: actor,
      assignees: loginsFromIds(Array.isArray(input.assigneeIds) ? input.assigneeIds : []),
      labels: await labelNamesFromIds(
        ctx,
        repo.key,
        Array.isArray(input.labelIds) ? input.labelIds : [],
      ),
      ...(milestoneFromId(input.milestoneId) !== undefined
        ? { milestone: milestoneFromId(input.milestoneId) }
        : {}),
      commentCount: 0,
      createdAt: now,
      updatedAt: now,
    };
    await storeRepo.issues.put(issue, 0);

    notify(ctx.deps, {
      logins: issue.assignees,
      actor: actor.login,
      repo: repo.key,
      subjectType: "issue",
      subjectNumber: number,
      reason: "assign",
      title: issue.title,
      url: htmlUrl(ctx.deps, `/${repo.key}/issues/${number}`),
    });

    return {
      issue: await issueObject(ctx, repo, issue, storeRepo),
      clientMutationId: input.clientMutationId ?? null,
    };
  };

  field(schema, "Mutation", "addComment").resolve = async (
    _source,
    args: { input: Record<string, any> },
    context,
  ) => {
    const ctx = context as GraphQLContext;
    const input = args.input;
    const found = await findIssueAsync(ctx, String(input.subjectId ?? ""));
    if (!found) throw new Error("Not Found");

    const actor = actorFromClaims(ctx.claims, ctx.deps.publicUrl);
    const now = ctx.deps.now();
    const comment = {
      id: crypto.randomUUID(),
      version: 1,
      subjectType: "issue" as const,
      subjectNumber: found.issue.number,
      author: actor,
      body: String(input.body ?? ""),
      createdAt: now,
      updatedAt: now,
    };
    await ctx.deps.store.repo(found.key).comments.put(comment, 0);

    notify(ctx.deps, {
      logins: [found.issue.author.login, ...found.issue.assignees],
      actor: actor.login,
      repo: found.key,
      subjectType: "issue",
      subjectNumber: found.issue.number,
      reason: "comment",
      title: found.issue.title,
      url: htmlUrl(ctx.deps, `/${found.key}/issues/${found.issue.number}`),
    });

    return {
      commentEdge: {
        node: commentObject(ctx, found.key, comment),
      },
      clientMutationId: input.clientMutationId ?? null,
    };
  };

  const setIssueState = async (ctx: GraphQLContext, issueId: string, state: "open" | "closed") => {
    const found = await findIssueAsync(ctx, issueId);
    if (!found) throw new Error("Not Found");
    await requireWrite(ctx, found.key);
    const repo = ctx.deps.store.repo(found.key);
    const now = ctx.deps.now();
    const updated = await mutateIssueRecord(repo, found.issue.number, (issue) => ({
      ...issue,
      state,
      ...(state === "closed" ? { closedAt: now } : { closedAt: undefined }),
      updatedAt: now,
    }));
    if (!updated) throw new Error("Not Found");
    return issueObject(ctx, found.repo, updated, repo);
  };

  field(schema, "Mutation", "closeIssue").resolve = async (
    _source,
    args: { input: Record<string, any> },
    context,
  ) => {
    const ctx = context as GraphQLContext;
    const issue = await setIssueState(ctx, String(args.input.issueId ?? ""), "closed");
    return { issue, clientMutationId: args.input.clientMutationId ?? null };
  };

  field(schema, "Mutation", "reopenIssue").resolve = async (
    _source,
    args: { input: Record<string, any> },
    context,
  ) => {
    const ctx = context as GraphQLContext;
    const issue = await setIssueState(ctx, String(args.input.issueId ?? ""), "open");
    return { issue, clientMutationId: args.input.clientMutationId ?? null };
  };

  field(schema, "Mutation", "deleteIssue").resolve = async (
    _source,
    args: { input: Record<string, any> },
    context,
  ) => {
    const ctx = context as GraphQLContext;
    const found = await findIssueAsync(ctx, String(args.input.issueId ?? ""));
    if (!found) throw new Error("Not Found");
    if (!canWrite(await contextAccess(ctx), found.key)) throw new Error("Not Found");

    const storeRepo = ctx.deps.store.repo(found.key);
    await storeRepo.issues.delete(found.issue.id, found.issue.version);
    for (const comment of (await storeRepo.comments.list()).filter(
      (entry) => entry.subjectType === "issue" && entry.subjectNumber === found.issue.number,
    )) {
      await storeRepo.comments.delete(comment.id, comment.version);
    }

    const meta = await ctx.deps.store.repositories.get(found.key);
    return {
      repository: meta ? await repoObject(ctx, meta, { defaultBranch: meta.defaultBranch }) : null,
      clientMutationId: args.input.clientMutationId ?? null,
    };
  };

  field(schema, "Mutation", "updateIssue").resolve = async (
    _source,
    args: { input: Record<string, any> },
    context,
  ) => {
    const ctx = context as GraphQLContext;
    const input = args.input;
    const found = await findIssueAsync(ctx, String(input.id ?? ""));
    if (!found) throw new Error("Not Found");
    await requireWrite(ctx, found.key);

    const repo = ctx.deps.store.repo(found.key);
    const now = ctx.deps.now();
    const actor = actorFromClaims(ctx.claims, ctx.deps.publicUrl);
    // The wire spells the ladder in upper case; the record keeps the words 0114 names.
    const nextStatus =
      input.status === undefined || input.status === null
        ? undefined
        : (String(input.status).toLowerCase() as IssueStatus);
    const statusChanges = input.status !== undefined && nextStatus !== found.issue.status;
    let statusFrom: IssueStatus | undefined;
    const updated = await mutateIssueRecord(
      repo,
      found.issue.number,
      async (issue) => {
        const next = { ...issue };
        if (typeof input.title === "string") next.title = input.title;
        if (typeof input.body === "string") next.body = input.body;
        if (input.state === "OPEN" || input.state === "CLOSED") {
          next.state = input.state === "CLOSED" ? "closed" : "open";
          if (next.state === "closed") next.closedAt = now;
          else delete next.closedAt;
        }
        if (Array.isArray(input.labelIds)) {
          next.labels = await labelNamesFromIds(ctx, found.key, input.labelIds);
        }
        if (Array.isArray(input.assigneeIds)) {
          next.assignees = loginsFromIds(input.assigneeIds);
        }
        if (input.milestoneId !== undefined) {
          const number = milestoneFromId(input.milestoneId);
          if (number === undefined) delete next.milestone;
          else next.milestone = number;
        }
        if (input.status !== undefined) {
          statusFrom = issue.status;
          if (nextStatus === undefined) delete next.status;
          else next.status = nextStatus;
        }
        next.updatedAt = now;
        return next;
      },
      // A status change is audited beside the write (0013), exactly as the REST patch
      // does it, so the two APIs cannot disagree about what was recorded.
      statusChanges
        ? {
            deps: ctx.deps,
            audit: (next: IssueRecord) => ({
              at: now,
              actor,
              action: "issue.status",
              scope: found.key,
              target: `${found.key}#${found.issue.number}`,
              detail: statusDetail(statusFrom, next.status),
            }),
          }
        : undefined,
    );
    if (!updated) throw new Error("Not Found");
    return {
      issue: await issueObject(ctx, found.repo, updated, repo),
      clientMutationId: input.clientMutationId ?? null,
    };
  };
}
