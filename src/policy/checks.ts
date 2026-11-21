/**
 * Checks and commit statuses (D38).
 *
 * Korrekt owns the *result*: a runner reports it over the API with a scoped token, and the
 * forge decides what it means for a merge. That is the whole trust boundary — the forge
 * never executes build code, so a compromised runner can lie about its own results and
 * nothing else.
 *
 * Two shapes live here because GitHub has two: `check_runs` (named, with a status and a
 * conclusion) and `statuses` (a context and a state). Both count toward the same
 * question, "may this merge", and the answer is per *context*: the latest result for a
 * name is the one that decides.
 */

import type {
  CheckConclusion,
  CheckRunRecord,
  RepoStore,
  StatusRecord,
} from "../store/types";

export interface ContextResult {
  context: string;
  state: "success" | "failure" | "pending" | "neutral";
  description?: string;
}

/** The latest result per context, check runs first because they are the richer shape. */
export async function contextResults(
  repo: RepoStore,
  sha: string,
): Promise<Map<string, ContextResult>> {
  const results = new Map<string, ContextResult>();

  const statuses = (await repo.statuses.list())
    .filter((status) => status.sha === sha)
    .sort((left, right) => left.createdAt - right.createdAt);
  for (const status of statuses) {
    results.set(status.context, {
      context: status.context,
      state:
        status.state === "success"
          ? "success"
          : status.state === "pending"
            ? "pending"
            : "failure",
      ...(status.description ? { description: status.description } : {}),
    });
  }

  const runs = (await repo.checkRuns.list())
    .filter((run) => run.headSha === sha)
    .sort((left, right) => (left.startedAt ?? 0) - (right.startedAt ?? 0));
  for (const run of runs) {
    results.set(run.name, {
      context: run.name,
      state: runState(run),
      ...(run.output?.title ? { description: run.output.title } : {}),
    });
  }

  return results;
}

export function runState(run: CheckRunRecord): ContextResult["state"] {
  if (run.status !== "completed") return "pending";
  switch (run.conclusion) {
    case "success":
    case "skipped":
      return "success";
    case "neutral":
      return "neutral";
    default:
      return "failure";
  }
}

/**
 * Which required checks are not satisfied. A required name with no result is a failure,
 * not a pass: silence is the failure mode a required check exists to prevent.
 */
export async function unsatisfiedChecks(
  repo: RepoStore,
  sha: string,
  required: string[] | undefined,
): Promise<string[]> {
  if (!required?.length) return [];
  const results = await contextResults(repo, sha);
  return required.filter((name) => results.get(name)?.state !== "success");
}

/** The combined status for a commit, in GitHub's shape. */
export async function combinedStatus(
  repo: RepoStore,
  sha: string,
): Promise<{
  state: "success" | "failure" | "pending";
  total_count: number;
  statuses: StatusRecord[];
}> {
  const statuses = (await repo.statuses.list())
    .filter((status) => status.sha === sha)
    .sort((left, right) => right.createdAt - left.createdAt);

  const contextResults = new Map<string, StatusRecord>();
  for (const status of [...statuses].reverse()) contextResults.set(status.context, status);
  const latest = [...contextResults.values()];

  const state: "success" | "failure" | "pending" =
    latest.length === 0
      ? "pending"
      : latest.some((status) => status.state === "failure" || status.state === "error")
        ? "failure"
        : latest.some((status) => status.state === "pending")
          ? "pending"
          : "success";

  return { state, total_count: latest.length, statuses };
}

export const CHECK_CONCLUSIONS: CheckConclusion[] = [
  "success",
  "failure",
  "neutral",
  "cancelled",
  "timed_out",
  "action_required",
  "skipped",
];
