import { type GraphQLSchema } from "graphql";

import { createPullRequestTrigger } from "../../../ci/trigger";
import { deleteProposalBranch, isProposalRef, proposalRef } from "../../../policy/proposals";
import { type PullRecord } from "../../../store/types";
import { actorFromClaims, canWrite } from "../../v3/helpers";
import { announcePullEdited, announcePullOpened } from "../../announce";
import { pullCreationRefusal, resolvePullHead } from "../../v3/pulls";
import { contextAccess, field, requireWrite, type GraphQLContext } from "./core";
import { branchShaFor, pullObject } from "./objects/pull";
import { findPullAsync, mutatePullRecord } from "./objects/records";
import { repositoryFromNode } from "./objects/repository";

export function registerPullMutations(schema: GraphQLSchema): void {
  field(schema, "Mutation", "createPullRequest").resolve = async (
    _source,
    args: { input: Record<string, any> },
    context,
  ) => {
    const ctx = context as GraphQLContext;
    const input = args.input;
    // Read on the target, write on the branch being proposed: a head elsewhere is a write on
    // that repository, exactly as in the REST route, and never on the repository being proposed to.
    const repo = await repositoryFromNode(ctx, String(input.repositoryId ?? ""));
    if (!repo) throw new Error("Not Found");

    const baseRef = String(input.baseRefName ?? "");
    const headRefName = String(input.headRefName ?? "");
    if (!baseRef || !headRefName) {
      throw new Error("baseRefName and headRefName must name two branches");
    }

    let headInput = headRefName;
    if (input.headRepositoryId) {
      const named = await repositoryFromNode(ctx, String(input.headRepositoryId));
      if (!named) throw new Error("Head repository not found");
      if (!headRefName.includes(":")) headInput = `${named.key}:${headRefName}`;
    }

    const resolved = await resolvePullHead(
      ctx.deps,
      ctx.claims,
      await contextAccess(ctx),
      repo.key,
      headInput,
    );
    if (!resolved.ok) throw new Error(resolved.message);
    const head = resolved.head;
    const crossRepository = head.repoKey !== repo.key;

    if (head.ref === baseRef && !crossRepository) {
      throw new Error("baseRefName and headRefName must name two branches");
    }
    if (!canWrite(await contextAccess(ctx), head.repoKey)) {
      throw new Error(`You do not have write access to ${head.repoKey}.`);
    }

    const baseSha = await branchShaFor(ctx, repo.key, baseRef);
    if (!baseSha) throw new Error("Branch not found");
    // `gh pr create` arrives here, so the refusal REST makes must be made here too (0115).
    const refusal = await pullCreationRefusal(
      ctx.deps,
      repo.key,
      head.sha,
      baseSha,
      crossRepository,
    );
    if (refusal) throw new Error(refusal);
    const headSha = head.sha;

    const repoStore = ctx.deps.store.repo(repo.key);
    const number = await repoStore.allocate("pull");
    const actor = actorFromClaims(ctx.claims, ctx.deps.publicUrl);
    const now = ctx.deps.now();
    const pull: PullRecord = {
      id: String(number),
      version: 1,
      number,
      title: String(input.title ?? ""),
      body: String(input.body ?? ""),
      state: "open",
      draft: input.draft === true,
      author: actor,
      headRef: head.ref,
      headSha,
      // Absent for a branch here; see `PullRecord.headRepo`.
      ...(crossRepository ? { headRepo: head.repoKey } : {}),
      baseRef,
      baseSha,
      createdAt: now,
      updatedAt: now,
    };
    await repoStore.pulls.put(pull, 0);
    const meta = await ctx.deps.store.repositories.get(repo.key);
    await announcePullOpened(ctx.deps, repo.key, pull, actor, [meta?.createdBy.login]);

    // `gh pr create` comes through here, not through the REST route, so a `pull_request`
    // pipeline has to start from this path too or the command every reviewer uses would
    // open a pull request with no check on it. A head in another repository starts no run,
    // for the reasons written at the REST route: the pipeline and the commit are in that
    // repository and the checks of a run land there, while this pull request's gate reads here.
    if (!crossRepository) {
      await createPullRequestTrigger(ctx.deps)({
        repoKey: repo.key,
        number,
        headRef: head.ref,
        headSha,
        baseRef,
        baseSha,
      });
    }

    return {
      pullRequest: await pullObject(ctx, repo, pull),
      clientMutationId: input.clientMutationId ?? null,
    };
  };

  field(schema, "Mutation", "closePullRequest").resolve = async (
    _source,
    args: { input: Record<string, any> },
    context,
  ) => {
    const ctx = context as GraphQLContext;
    const found = await findPullAsync(ctx, String(args.input.pullRequestId ?? ""));
    if (!found) throw new Error("Not Found");
    await requireWrite(ctx, found.key);
    const repo = ctx.deps.store.repo(found.key);
    const updated = await mutatePullRecord(repo, found.pull.number, (pull) => ({
      ...pull,
      state: "closed",
      closedAt: ctx.deps.now(),
      updatedAt: ctx.deps.now(),
    }));
    if (!updated) throw new Error("Not Found");
    // 0056: `gh pr close` arrives here, so this is the close path a proposal actually
    // takes. The branch and the pull request are closed together, or the 1:1 mapping
    // (0054) leaves a branch nobody owns and a quota slot nobody freed.
    await deleteProposalBranch(ctx.deps.enroute, found.key, updated);
    announcePullEdited(
      ctx.deps,
      found.key,
      updated,
      actorFromClaims(ctx.claims, ctx.deps.publicUrl),
      found.pull,
    );
    return {
      pullRequest: await pullObject(ctx, found.repo, updated),
      clientMutationId: args.input.clientMutationId ?? null,
    };
  };

  field(schema, "Mutation", "reopenPullRequest").resolve = async (
    _source,
    args: { input: Record<string, any> },
    context,
  ) => {
    const ctx = context as GraphQLContext;
    const found = await findPullAsync(ctx, String(args.input.pullRequestId ?? ""));
    if (!found) throw new Error("Not Found");
    await requireWrite(ctx, found.key);
    if (found.pull.state === "merged") throw new Error("A merged pull request cannot be reopened");
    // 0056: closing a proposal deleted its branch, so there is nothing to reopen.
    if (isProposalRef(proposalRef(found.pull.headRef))) {
      throw new Error(
        "A closed proposal cannot be reopened; push the branch again to open a new one",
      );
    }
    const repo = ctx.deps.store.repo(found.key);
    const updated = await mutatePullRecord(repo, found.pull.number, (pull) => ({
      ...pull,
      state: "open",
      closedAt: undefined,
      updatedAt: ctx.deps.now(),
    }));
    if (!updated) throw new Error("Not Found");
    announcePullEdited(
      ctx.deps,
      found.key,
      updated,
      actorFromClaims(ctx.claims, ctx.deps.publicUrl),
      found.pull,
    );
    return {
      pullRequest: await pullObject(ctx, found.repo, updated),
      clientMutationId: args.input.clientMutationId ?? null,
    };
  };

  field(schema, "Mutation", "markPullRequestReadyForReview").resolve = async (
    _source,
    args: { input: Record<string, any> },
    context,
  ) => {
    const ctx = context as GraphQLContext;
    const found = await findPullAsync(ctx, String(args.input.pullRequestId ?? ""));
    if (!found) throw new Error("Not Found");
    await requireWrite(ctx, found.key);
    const repo = ctx.deps.store.repo(found.key);
    const updated = await mutatePullRecord(repo, found.pull.number, (pull) => ({
      ...pull,
      draft: false,
      updatedAt: ctx.deps.now(),
    }));
    if (!updated) throw new Error("Not Found");
    announcePullEdited(
      ctx.deps,
      found.key,
      updated,
      actorFromClaims(ctx.claims, ctx.deps.publicUrl),
      found.pull,
    );
    return {
      pullRequest: await pullObject(ctx, found.repo, updated),
      clientMutationId: args.input.clientMutationId ?? null,
    };
  };

  field(schema, "Mutation", "convertPullRequestToDraft").resolve = async (
    _source,
    args: { input: Record<string, any> },
    context,
  ) => {
    const ctx = context as GraphQLContext;
    const found = await findPullAsync(ctx, String(args.input.pullRequestId ?? ""));
    if (!found) throw new Error("Not Found");
    await requireWrite(ctx, found.key);
    const repo = ctx.deps.store.repo(found.key);
    const updated = await mutatePullRecord(repo, found.pull.number, (pull) => ({
      ...pull,
      draft: true,
      updatedAt: ctx.deps.now(),
    }));
    if (!updated) throw new Error("Not Found");
    announcePullEdited(
      ctx.deps,
      found.key,
      updated,
      actorFromClaims(ctx.claims, ctx.deps.publicUrl),
      found.pull,
    );
    return {
      pullRequest: await pullObject(ctx, found.repo, updated),
      clientMutationId: args.input.clientMutationId ?? null,
    };
  };
}
