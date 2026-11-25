import { iso } from "../../v3/helpers";
import { type GraphQLContext } from "./core";

/**
 * The rollup `gh pr checks` reads (D38). Both shapes appear as themselves, because the
 * union is what the CLI distinguishes and a fabricated single kind would hide a failure.
 */
export async function rollupFor(
  ctx: GraphQLContext,
  key: string,
  sha: string,
): Promise<{ contexts: Record<string, unknown> }> {
  const repo = ctx.deps.store.repo(key);
  const defaultBranch = await defaultBranchOf(ctx, key);
  const rule = (await repo.protections.list()).find(
    (candidate) => candidate.pattern === `refs/heads/${defaultBranch}`,
  );
  const required = new Set(rule?.requiredStatusChecks ?? []);

  // One context per check name, the latest run of it: a re-run writes a second record for
  // the same name, and the rollup's job is the current result of that check. Listing both
  // printed the same check twice and made the summary depend on the order records arrived.
  const runs = (await repo.checkRuns.list()).filter((run) => run.headSha === sha);
  const latest = new Map<string, (typeof runs)[number]>();
  for (const run of runs) {
    const seen = latest.get(run.name);
    if (!seen || (run.startedAt ?? 0) >= (seen.startedAt ?? 0)) latest.set(run.name, run);
  }

  const nodes: Array<Record<string, unknown>> = [...latest.values()].map((run) => ({
    __typename: "CheckRun",
    name: run.name,
    status:
      run.status === "completed"
        ? "COMPLETED"
        : run.status === "in_progress"
          ? "IN_PROGRESS"
          : "QUEUED",
    conclusion: run.conclusion ? run.conclusion.toUpperCase() : null,
    startedAt: run.startedAt ? iso(run.startedAt) : null,
    completedAt: run.completedAt ? iso(run.completedAt) : null,
    detailsUrl: run.detailsUrl ?? null,
    // A suite exists for these runs (its id is derived from the commit), but it is not a
    // GitHub Actions workflow run, and naming one would be a workflow that never ran.
    checkSuite: { __typename: "CheckSuite", workflowRun: null },
    required: required.has(run.name),
  }));

  for (const status of (await repo.statuses.list()).filter((entry) => entry.sha === sha)) {
    nodes.push({
      __typename: "StatusContext",
      context: status.context,
      state: status.state.toUpperCase(),
      targetUrl: status.targetUrl ?? null,
      createdAt: iso(status.createdAt),
      description: status.description ?? null,
      required: required.has(status.context),
    });
  }

  return {
    contexts: {
      nodes,
      totalCount: nodes.length,
      pageInfo: { hasNextPage: false, hasPreviousPage: false, endCursor: null, startCursor: null },
    },
  };
}

export async function defaultBranchOf(ctx: GraphQLContext, key: string): Promise<string> {
  return (await ctx.deps.store.repositories.get(key))?.defaultBranch ?? "main";
}
