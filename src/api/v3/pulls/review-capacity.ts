import {
  approvalStoreFor,
  chooseCapacity,
  evaluateApprovalRules,
  isEligibleFor,
  loadTeamLookup,
  pullChangedPaths,
  FLOOR_CAPACITY,
} from "../../../policy/approval-rules";
import type { PullRecord } from "../../../store/types";
import { type ApiDeps } from "../helpers";

/**
 * Which requirement an approval answers (0030).
 *
 * A caller may name one (`capacity`, or `approving_as` for the UI); otherwise the
 * first unmet requirement the approver is eligible for is chosen, then the floor.
 * The choice is refused when the named requirement does not apply or the person
 * cannot satisfy it, because a capacity nobody is eligible for is a silent no-op.
 */
export async function reviewCapacity(
  deps: ApiDeps,
  key: string,
  pull: PullRecord,
  login: string,
  requested: string | undefined,
): Promise<{ ok: true; capacity?: string; ruleId?: string } | { ok: false; message: string }> {
  const store = approvalStoreFor(deps);
  if (!store) return { ok: true };

  const rules = await store.loadRules(key);
  const team = await loadTeamLookup(deps.store, rules);
  const satisfactions = await store.listSatisfactions(key, pull.number);
  const changed = await pullChangedPaths(deps, key, pull).catch(() => ({
    paths: [] as string[],
    truncated: true,
  }));
  const evaluation = evaluateApprovalRules({
    rules,
    changedPaths: changed.paths,
    truncated: changed.truncated,
    satisfactions,
    headSha: pull.headSha,
    team,
    viewer: login,
  });

  if (requested !== undefined) {
    const requirement = evaluation.requirements.find((candidate) => candidate.key === requested);
    if (!requirement) {
      return { ok: false, message: "That requirement does not apply to this pull request." };
    }
    if (!isEligibleFor(requirement, login, team)) {
      return {
        ok: false,
        message: `You are not eligible to approve as ${requirement.label}.`,
      };
    }
    return {
      ok: true,
      capacity: requirement.key,
      ...(requirement.ruleId ? { ruleId: requirement.ruleId } : {}),
    };
  }

  const chosen = chooseCapacity(evaluation, login, team);
  return chosen
    ? {
        ok: true,
        capacity: chosen.key,
        ...(chosen.ruleId ? { ruleId: chosen.ruleId } : {}),
      }
    : { ok: true, capacity: FLOOR_CAPACITY };
}
