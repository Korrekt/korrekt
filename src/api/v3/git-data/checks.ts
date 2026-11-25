import type {
  CheckConclusion,
  CheckRunRecord,
  RepoStore,
  StatusRecord,
} from "../../../store/types";
import { apiUrl, iso, nodeId, numericId, userJson, type ApiDeps } from "../helpers";

export function checkRunJson(
  deps: ApiDeps,
  key: string,
  run: CheckRunRecord,
): Record<string, unknown> {
  return {
    id: numericId(run.id),
    node_id: nodeId("CheckRun", run.id),
    name: run.name,
    head_sha: run.headSha,
    status: run.status,
    conclusion: run.conclusion ?? null,
    external_id: run.externalId ?? null,
    details_url: run.detailsUrl ?? null,
    started_at: run.startedAt ? iso(run.startedAt) : null,
    completed_at: run.completedAt ? iso(run.completedAt) : null,
    output: {
      title: run.output?.title ?? null,
      summary: run.output?.summary ?? null,
    },
    check_suite: { id: suiteIdFor(key, run.headSha) },
    app: { slug: run.runner ? "korrekt-runner" : "korrekt" },
    url: apiUrl(deps, `/repos/${key}/check-runs/${run.id}`),
  };
}

/**
 * A suite is the set of checks reported for one commit. Every report arrives through the
 * same writer (D38), so there is one suite per commit rather than one per app — and its id
 * is derived from the commit, which is how `check-runs` and `check-suites` name the same
 * suite instead of each inventing one.
 */
function suiteIdFor(key: string, headSha: string): number {
  return numericId(`${key}:${headSha}:suite`);
}

/** The runs a suite covers: exactly what `check-runs` lists for the same commit. */
export async function runsFor(repo: RepoStore, sha: string): Promise<CheckRunRecord[]> {
  return (await repo.checkRuns.list())
    .filter((run) => run.headSha === sha)
    .sort((left, right) => (right.startedAt ?? 0) - (left.startedAt ?? 0));
}

const FAILING_CONCLUSIONS: CheckConclusion[] = [
  "failure",
  "timed_out",
  "cancelled",
  "action_required",
];

/** The worst conclusion any run reached, said in that run's own words. */
function suiteConclusion(runs: CheckRunRecord[]): CheckConclusion {
  const failing = runs.find(
    (run) => run.conclusion && FAILING_CONCLUSIONS.includes(run.conclusion),
  );
  if (failing?.conclusion) return failing.conclusion;
  if (runs.every((run) => run.conclusion === "skipped")) return "skipped";
  if (runs.every((run) => run.conclusion === "success")) return "success";
  return "neutral";
}

export function checkSuiteJson(
  deps: ApiDeps,
  key: string,
  sha: string,
  repository: Record<string, unknown>,
  runs: CheckRunRecord[],
): Record<string, unknown> {
  const id = suiteIdFor(key, sha);
  const running = runs.find((run) => run.status !== "completed");
  const started = runs.map((run) => run.startedAt ?? deps.now());
  const finished = runs.map((run) => run.completedAt ?? run.startedAt ?? deps.now());

  return {
    id,
    node_id: nodeId("CheckSuite", id),
    // The projection records a commit, not the branch it arrived on, so the branch is
    // unknown here rather than guessed from whichever ref happens to point at the commit.
    head_branch: null,
    head_sha: sha,
    status: running ? running.status : "completed",
    conclusion: running ? null : suiteConclusion(runs),
    url: apiUrl(deps, `/repos/${key}/check-suites/${id}`),
    // GitHub's sentinel for "no base was recorded"; Korrekt has no suite record to hold one.
    before_sha: "0".repeat(/^[0-9a-f]{40}$|^[0-9a-f]{64}$/i.test(sha) ? sha.length : 40),
    after_sha: sha,
    pull_requests: [],
    app: { slug: "korrekt" },
    repository,
    created_at: iso(Math.min(...started)),
    updated_at: iso(Math.max(...finished)),
    latest_check_runs_count: runs.length,
    check_runs_url: apiUrl(deps, `/repos/${key}/check-suites/${id}/check-runs`),
  };
}

/** The suite a numeric id names, found the same way `check-suites` builds it. */
export async function suiteByProviderId(
  repo: RepoStore,
  key: string,
  id: string,
): Promise<{ sha: string; runs: CheckRunRecord[] } | undefined> {
  const runs = await repo.checkRuns.list();
  const sha = [...new Set(runs.map((run) => run.headSha))].find(
    (candidate) => String(suiteIdFor(key, candidate)) === id,
  );
  return sha ? { sha, runs: await runsFor(repo, sha) } : undefined;
}

export async function statusJson(
  deps: ApiDeps,
  key: string,
  status: StatusRecord,
): Promise<Record<string, unknown>> {
  return {
    id: numericId(status.id),
    node_id: nodeId("StatusContext", status.id),
    state: status.state,
    context: status.context,
    description: status.description ?? null,
    target_url: status.targetUrl ?? null,
    creator: await userJson(deps, status.creator),
    created_at: iso(status.createdAt),
    updated_at: iso(status.createdAt),
    url: apiUrl(deps, `/repos/${key}/commits/${status.sha}/statuses`),
  };
}
