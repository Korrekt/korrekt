/**
 * The pull-shaped helpers every surface shares: what a pull changed, and which approvals a
 * push invalidates (0037).
 */

import type { Store, TeamRecord } from "../../store/types";
import { evaluateApprovalRules, isEligibleFor } from "./evaluate";
import { approvalStoreFor } from "./resolve";
import { capacityForRule, patternMatches } from "./shared";
import type {
  ApprovalDiffDeps,
  ApprovalEvaluation,
  ApprovalPull,
  ApprovalRule,
  RequirementState,
} from "./types";

export async function pullChangedPaths(
  deps: ApprovalDiffDeps,
  key: string,
  pull: ApprovalPull,
): Promise<{ paths: string[]; truncated: boolean }> {
  const bases = await deps.enroute.findMergeBases(key, pull.headSha, pull.baseSha);
  const base = bases.baseCommitIds[0] ?? pull.baseSha;
  const diff = await deps.enroute.diffCommit(key, pull.headSha, base);
  return { paths: diff.changes.map((change) => change.path), truncated: diff.truncated };
}

async function dismissStaleFor(
  deps: ApprovalDiffDeps,
  key: string,
  pull: ApprovalPull,
): Promise<boolean> {
  const protections = await deps.store.repo(key).protections.list();
  const refname = `refs/heads/${pull.baseRef}`;
  const rule = protections.find((candidate) =>
    candidate.pattern.endsWith("*")
      ? refname.startsWith(candidate.pattern.slice(0, -1))
      : candidate.pattern === refname,
  );
  return rule?.dismissStale ?? true;
}

/**
 * Resolves every team a rule set names once, so evaluation itself stays
 * synchronous and two requirements cannot see different rosters.
 */
export async function loadTeamLookup(
  store: Store,
  rules: ApprovalRule[],
): Promise<(id: string) => TeamRecord | undefined> {
  const ids = new Set<string>();
  for (const rule of rules) {
    for (const approver of rule.approvers) {
      if (approver.kind === "team") ids.add(approver.subject);
    }
  }
  const found = new Map<string, TeamRecord>();
  await Promise.all(
    [...ids].map(async (id) => {
      const record = await store.teams.get(id);
      if (record) found.set(id, record);
    }),
  );
  return (id) => found.get(id);
}

/**
 * The one evaluation the merge gate, GraphQL and the requirements endpoint use.
 * `undefined` means no approval-rule store is configured and the caller should
 * keep using the legacy branch-protection evaluation.
 */
export async function evaluatePullApprovals(
  deps: ApprovalDiffDeps,
  key: string,
  pull: ApprovalPull,
  viewer?: string,
): Promise<ApprovalEvaluation | undefined> {
  const store = approvalStoreFor(deps);
  if (!store) return undefined;

  const rules = await store.loadRules(key);
  const satisfactions = await store.listSatisfactions(key, pull.number);
  const dismissStale = await dismissStaleFor(deps, key, pull);
  const team = await loadTeamLookup(deps.store, rules);

  let changed: { paths: string[]; truncated: boolean } = { paths: [], truncated: true };
  try {
    changed = await pullChangedPaths(deps, key, pull);
  } catch {
    // The diff could not be read. "I cannot check" must not read as "nothing
    // changed": every path rule applies, which is the failing-closed answer.
    changed = { paths: [], truncated: true };
  }

  return evaluateApprovalRules({
    rules,
    changedPaths: changed.paths,
    truncated: changed.truncated,
    satisfactions,
    headSha: pull.headSha,
    dismissStale,
    team,
    ...(viewer !== undefined ? { viewer } : {}),
  });
}

/**
 * Targeted dismissal (0037): a push invalidates only the requirements whose
 * paths it changed. The floor is untouched — it counts whoever remains.
 */
export async function dismissOnPush(
  deps: ApprovalDiffDeps,
  key: string,
  pull: ApprovalPull,
  fromSha: string,
  toSha: string,
): Promise<number> {
  const store = approvalStoreFor(deps);
  if (!store) return 0;
  if (fromSha === toSha) return 0;
  if (!(await dismissStaleFor(deps, key, pull))) return 0;

  const rules = await store.loadRules(key);
  const diff = await deps.enroute.diffCommit(key, toSha, fromSha);
  const paths = diff.changes.map((change) => change.path);

  const capacities = rules
    .filter((rule) => rule.mode === "path" || rule.mode === "exclusive")
    .filter((rule) => diff.truncated || paths.some((path) => patternMatches(rule.pattern, path)))
    .map((rule) => capacityForRule(rule.id));

  const dismissed = await store.dismissSatisfactions(key, pull.number, capacities);
  // Whatever survived did not see the changed paths, so it holds for the new
  // head. Failing to carry would turn every push into a full reset.
  await store.carrySatisfactions(key, pull.number, toSha);
  return dismissed;
}

/**
 * The requirement a review should default to when the caller did not choose
 * one: the first unmet requirement the author of the review is eligible for,
 * then the floor, then any eligible requirement.
 */
export function chooseCapacity(
  evaluation: ApprovalEvaluation,
  login: string,
  team?: (id: string) => TeamRecord | undefined,
): RequirementState | undefined {
  const eligible = evaluation.requirements.filter((requirement) =>
    isEligibleFor(requirement, login, team),
  );
  return (
    eligible.find((requirement) => requirement.blocking && !requirement.satisfied) ??
    eligible.find((requirement) => !requirement.satisfied) ??
    eligible.find((requirement) => requirement.kind === "floor") ??
    eligible[0]
  );
}
