import type { CheckRow, PullRow } from "../console";
import type { RequirementRow } from "../pages";
import type { WebRuntime } from "../runtime/chain";
import type { WebContext } from "../runtime/types";
import type { ProposalsJson, RepoJson, RequirementJson, RequirementsJson } from "../runtime/types";

export interface PullGate {
  canWrite: boolean;
  mergeable: boolean | undefined;
  mergeMessage: string | undefined;
  requirements: RequirementRow[];
  proposal: { owner: string; draft: boolean; canManage: boolean } | null;
  teams: Array<{ id: string; name: string }>;
  checks: CheckRow[];
  queue: { state: string; error?: string | null } | undefined;
  capacities: Array<{ key: string; label: string }>;
}

export async function pullGate(
  rt: WebRuntime,
  c: WebContext,
  input: { key: string; login: string | null; repo: RepoJson; selected: PullRow | null },
): Promise<PullGate> {
  const { apiAnswer } = rt;
  const { key, login, repo, selected } = input;
  // What the record's own page offered beside it: the merge gate, the proposal behind
  // the branch, the reviewers, the checks and the queue. Each is read only for the
  // selected record, and only where the control it feeds can exist — an open pull for
  // the gate and the queue, a signed-in reader for the team roster.
  const canWrite = repo.permissions?.push === true;
  let mergeable: boolean | undefined;
  let mergeMessage: string | undefined;
  let requirements: RequirementRow[] = [];
  let proposal: { owner: string; draft: boolean; canManage: boolean } | null = null;
  let teams: Array<{ id: string; name: string }> = [];
  let checks: CheckRow[] = [];
  let queue: { state: string; error?: string | null } | undefined;
  let capacities: Array<{ key: string; label: string }> = [];
  if (selected) {
    const owner = c.req.param("owner") ?? "";
    const open = selected.state === "open";
    const headSha = selected.head.sha;
    // `apiAnswer`, not `apiJson`: every one of these is an optional part of the record,
    // and a 5xx on one of them must not blank the record the reader asked for. The pane
    // draws what it got and says nothing about what it did not.
    async function optional<T>(path?: string): Promise<T | undefined> {
      if (!path) return undefined;
      const answer = await apiAnswer<T>(c, path);
      return answer.ok ? answer.data : undefined;
    }
    const [status, evaluated, checkRuns, statuses, queueEntries, reviewTeams, proposals] =
      await Promise.all([
        optional<{
          mergeable: boolean;
          mergeable_state: string;
          message: string;
          requirements?: RequirementJson[];
        }>(open ? `/repos/${key}/pulls/${selected.number}/merge` : undefined),
        optional<RequirementsJson>(
          open ? `/repos/${key}/pulls/${selected.number}/requirements` : undefined,
        ),
        optional<{
          check_runs: Array<{
            name: string;
            status: string;
            conclusion: string | null;
            details_url: string | null;
          }>;
        }>(headSha ? `/repos/${key}/commits/${headSha}/check-runs` : undefined),
        optional<
          Array<{
            context: string;
            state: string;
            description: string | null;
            target_url: string | null;
          }>
        >(headSha ? `/repos/${key}/commits/${headSha}/statuses` : undefined),
        optional<Array<{ pull_number: number; state: string; error?: string | null }>>(
          open ? `/repos/${key}/merge-queue` : undefined,
        ),
        optional<Array<{ slug: string; name: string }>>(
          open && login ? `/orgs/${owner}/teams` : undefined,
        ),
        // 0050: the owner is in the branch name; the API lifts it out so this pane does
        // not have to parse a ref, and the draft state it returns is the one the control
        // changes.
        optional<ProposalsJson>(
          selected.head.ref.startsWith("pr/") ? `/repos/${key}/proposals` : undefined,
        ),
      ]);

    if (status) {
      mergeable = status.mergeable;
      mergeMessage = status.message;
    }
    // The evaluator's full answer: what the merge box lists, and which capacities this
    // viewer may choose in the review form (0034). Legacy protection still answers in
    // the same envelope, so one shape renders both.
    requirements = (evaluated?.requirements ?? status?.requirements ?? []).map((requirement) => ({
      key: String(requirement.key ?? requirement.label),
      kind: requirement.kind === "floor" || requirement.kind === "count" ? "floor" : "rule",
      ...(requirement.mode ? { mode: requirement.mode } : {}),
      label: requirement.label,
      ...(requirement.path ? { path: requirement.path } : {}),
      need: requirement.need,
      have: requirement.have,
      optional: requirement.optional === true,
      ...(requirement.blocking !== undefined ? { blocking: requirement.blocking } : {}),
      satisfied: requirement.satisfied,
      approvers: requirement.approvers ?? [],
      satisfiedBy: requirement.satisfiedBy ?? [],
      viewerCanApproveAs:
        requirement.viewer_can_approve_as === true || requirement.viewerEligible === true,
    }));
    // A review names the requirement it answers (0030). The floor is not a choice: a
    // review that satisfies a rule counts toward it too (0036).
    capacities = requirements
      .filter((requirement) => requirement.kind !== "floor" && requirement.viewerCanApproveAs)
      .map((requirement) => {
        const repeated =
          requirements.filter(
            (other) =>
              other.kind !== "floor" &&
              other.viewerCanApproveAs &&
              other.label === requirement.label,
          ).length > 1;
        return {
          key: requirement.key,
          label:
            repeated && requirement.path
              ? `${requirement.label} (${requirement.path})`
              : requirement.label,
        };
      });

    teams = (reviewTeams ?? []).map((team) => ({ id: `${owner}/${team.slug}`, name: team.name }));

    const proposalRecord = (proposals?.proposals ?? []).find(
      (candidate) => candidate.number === selected.number,
    );
    const proposalOwner = proposalRecord?.owner ?? selected.head.ref.split("/")[1];
    proposal =
      selected.head.ref.startsWith("pr/") && proposalOwner
        ? {
            owner: proposalOwner,
            draft: proposalRecord?.draft ?? selected.draft === true,
            canManage: login !== null && (login === selected.user?.login || canWrite),
          }
        : null;

    checks = [
      ...(checkRuns?.check_runs ?? []).map((check): CheckRow => ({
        name: check.name,
        state:
          check.status !== "completed"
            ? "pending"
            : check.conclusion === "success" || check.conclusion === "skipped"
              ? "success"
              : check.conclusion === "neutral"
                ? "neutral"
                : "failure",
        detail: check.conclusion ?? check.status.replace("_", " "),
        href: check.details_url,
      })),
      ...(statuses ?? []).map((entry): CheckRow => ({
        name: entry.context,
        state:
          entry.state === "success" ? "success" : entry.state === "pending" ? "pending" : "failure",
        detail: entry.description ?? entry.state,
        href: entry.target_url,
      })),
    ];

    const entry = (queueEntries ?? []).find((item) => item.pull_number === selected.number);
    queue = entry
      ? { state: entry.state, ...(entry.error ? { error: entry.error } : {}) }
      : undefined;
  }

  return {
    canWrite,
    mergeable,
    mergeMessage,
    requirements,
    proposal,
    teams,
    checks,
    queue,
    capacities,
  };
}
