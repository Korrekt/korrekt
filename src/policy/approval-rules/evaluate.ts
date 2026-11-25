/**
 * The one evaluation (0027, 0034): the floor, the path rules that stack, and the fallback
 * that applies only when no path rule matched.
 */

import type { TeamRecord } from "../../store/types";
import {
  FLOOR_CAPACITY,
  capacityForRule,
  literalPrefix,
  mostSpecific,
  normalizePath,
  patternMatches,
  specificity,
} from "./shared";
import type { ApprovalEvaluation, ApprovalRule, EvaluateOptions, RequirementState } from "./types";

function plural(count: number, singular: string, pluralForm: string): string {
  return `${count} ${count === 1 ? singular : pluralForm}`;
}

function approverNames(rule: ApprovalRule, team: EvaluateOptions["team"]): string[] {
  return rule.approvers.map((approver) =>
    approver.kind === "team"
      ? (team?.(approver.subject)?.name ?? `@${approver.subject} missing`)
      : `@${approver.subject}`,
  );
}

function labelFor(
  rule: ApprovalRule,
  applicable: ApprovalRule[],
  team: EvaluateOptions["team"],
): string {
  if (rule.label) return rule.label;
  const names = approverNames(rule, team);
  const path = literalPrefix(rule.pattern);

  // The path is omitted when the same team appears once among the applicable
  // rules (0031); two requirements from one team stay distinguishable.
  const repeated = rule.approvers.some((approver) => {
    if (approver.kind !== "team") return false;
    return (
      applicable.filter((candidate) =>
        candidate.approvers.some(
          (other) => other.kind === "team" && other.subject === approver.subject,
        ),
      ).length > 1
    );
  });

  const audience = names.join(", ");
  if (rule.mode === "fallback") return `${audience} (any path)`;
  if (!path) return audience;
  return repeated ? `${audience} (${path})` : audience;
}

function eligibleSet(rule: ApprovalRule, team: EvaluateOptions["team"]): Set<string> {
  const eligible = new Set<string>();
  for (const approver of rule.approvers) {
    if (approver.kind === "user") {
      eligible.add(approver.subject);
      continue;
    }
    for (const login of team?.(approver.subject)?.members ?? []) eligible.add(login);
  }
  return eligible;
}

export function isEligibleFor(
  requirement: RequirementState,
  login: string,
  team?: (id: string) => TeamRecord | undefined,
): boolean {
  if (requirement.kind === "floor") return true;
  return requirement.approvers.some((approver) =>
    approver.kind === "user"
      ? approver.subject === login
      : (team?.(approver.subject)?.members ?? []).includes(login),
  );
}

export function evaluateApprovalRules(input: EvaluateOptions): ApprovalEvaluation {
  const dismissStale = input.dismissStale ?? true;
  const team = input.team;
  const paths = input.changedPaths.map(normalizePath).filter((path) => path !== "");
  const truncated = input.truncated === true;

  const floorRule = input.rules
    .filter((rule) => rule.mode === "floor")
    .sort((left, right) => right.count - left.count)[0];
  const fallbackRules = input.rules.filter((rule) => rule.mode === "fallback");

  // Applicability is decided per changed path, then unioned: a narrow path
  // inherits its parents' rules, and an exclusive rule removes the broader ones
  // for the paths it matches (0028, 0034).
  const byRule = new Map<string, string[]>();
  let anyPathRuleMatched = false;
  const pathRules = input.rules.filter((rule) => rule.mode === "path" || rule.mode === "exclusive");

  if (truncated) {
    anyPathRuleMatched = pathRules.length > 0;
    for (const rule of pathRules) byRule.set(rule.id, paths);
  } else {
    for (const path of paths) {
      const exclusive = pathRules.filter(
        (rule) => rule.mode === "exclusive" && patternMatches(rule.pattern, path),
      );
      const chosen =
        exclusive.length > 0
          ? [mostSpecific(exclusive)]
          : pathRules.filter((rule) => rule.mode === "path" && patternMatches(rule.pattern, path));
      if (chosen.length > 0) anyPathRuleMatched = true;
      for (const rule of chosen) {
        const list = byRule.get(rule.id) ?? [];
        list.push(path);
        byRule.set(rule.id, list);
      }
    }
  }

  if (!anyPathRuleMatched) {
    for (const rule of fallbackRules) byRule.set(rule.id, paths);
  }

  const applicable = [...byRule.entries()]
    .map(([id, matched]) => ({
      rule: input.rules.find((candidate) => candidate.id === id),
      paths: matched,
    }))
    .filter((entry): entry is { rule: ApprovalRule; paths: string[] } => entry.rule !== undefined)
    .sort((left, right) => specificity(left.rule.pattern) - specificity(right.rule.pattern));

  const fresh = input.satisfactions.filter(
    (satisfaction) => !dismissStale || satisfaction.headSha === input.headSha,
  );
  const freshApprovers = new Set(fresh.map((satisfaction) => satisfaction.approver));

  const requirements: RequirementState[] = [];

  if (floorRule && floorRule.count > 0) {
    requirements.push({
      key: FLOOR_CAPACITY,
      kind: "floor",
      mode: "floor",
      label: plural(floorRule.count, "approving review", "approving reviews"),
      need: floorRule.count,
      have: freshApprovers.size,
      optional: false,
      blocking: true,
      satisfied: freshApprovers.size >= floorRule.count,
      approvers: [],
      satisfiedBy: [...freshApprovers].sort(),
      viewerEligible: input.viewer !== undefined,
    });
  }

  for (const { rule } of applicable) {
    const eligible = eligibleSet(rule, team);
    const satisfiedBy = [
      ...new Set(
        fresh
          .filter(
            (satisfaction) =>
              satisfaction.capacity === capacityForRule(rule.id) &&
              eligible.has(satisfaction.approver),
          )
          .map((satisfaction) => satisfaction.approver),
      ),
    ].sort();
    const requirement: RequirementState = {
      key: capacityForRule(rule.id),
      kind: "rule",
      ruleId: rule.id,
      mode: rule.mode,
      label: labelFor(
        rule,
        applicable.map((entry) => entry.rule),
        team,
      ),
      ...(rule.pattern ? { path: rule.pattern } : {}),
      need: rule.count,
      have: satisfiedBy.length,
      optional: rule.optional,
      blocking: !rule.optional,
      satisfied: satisfiedBy.length >= rule.count,
      approvers: rule.approvers.map((approver) => ({ ...approver })),
      satisfiedBy,
      viewerEligible: input.viewer !== undefined && eligible.has(input.viewer),
    };
    requirements.push(requirement);
  }

  const unmet = requirements.filter(
    (requirement) => requirement.blocking && !requirement.satisfied,
  );

  return {
    satisfied: unmet.length === 0,
    requirements,
    message:
      unmet.length === 0
        ? "Ready to merge"
        : unmet
            .map((requirement) => {
              const missing = requirement.need - requirement.have;
              return requirement.kind === "floor"
                ? `Needs ${plural(missing, "more approving review", "more approving reviews")}`
                : `Needs ${plural(missing, "more approval", "more approvals")} for ${requirement.label}`;
            })
            .join("; "),
    floor: floorRule?.count ?? 0,
  };
}
