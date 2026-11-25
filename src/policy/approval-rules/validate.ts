/** Validating a rule set before it is stored (0028, 0031, 0032, 0036). */

import {
  MAX_COUNT,
  MAX_LABEL,
  literalPrefix,
  normalizePath,
  patternIsClosing,
  patternIsImpossible,
} from "./shared";
import type { ApprovalRuleApprover, ApprovalRuleDraft, ApprovalValidationContext } from "./types";

const MODES: ReadonlySet<string> = new Set(["floor", "fallback", "path", "exclusive"]);

export function cleanApprovers(value: ApprovalRuleApprover[]): ApprovalRuleApprover[] {
  const seen = new Set<string>();
  const clean: ApprovalRuleApprover[] = [];
  for (const approver of value) {
    if (approver.kind !== "user" && approver.kind !== "team") continue;
    const subject = approver.subject.trim();
    if (subject === "") continue;
    const key = `${approver.kind}:${subject}`;
    if (seen.has(key)) continue;
    seen.add(key);
    clean.push({ kind: approver.kind, subject });
  }
  return clean;
}

/** The messages a write is refused with, empty when the rule is acceptable. */
export async function validateApprovalRule(
  draft: ApprovalRuleDraft,
  context: ApprovalValidationContext,
): Promise<string[]> {
  const refusals: string[] = [];
  const mode = draft.mode;

  if (!MODES.has(mode)) {
    refusals.push(`${String(mode)} is not an approval rule mode.`);
    return refusals;
  }
  if (mode === "floor") {
    refusals.push("The floor is a count, not a rule; set it separately.");
    return refusals;
  }
  if (!Number.isInteger(draft.count) || draft.count < 1 || draft.count > MAX_COUNT) {
    refusals.push(`A rule needs at least one approval, at most ${MAX_COUNT}.`);
  }

  const pattern = normalizePath(draft.pattern);
  if (pattern === "") refusals.push("A pattern is required.");
  else if (patternIsImpossible(pattern)) {
    refusals.push(`The pattern ${JSON.stringify(draft.pattern)} cannot match any path.`);
  }

  if (draft.label !== undefined && draft.label.length > MAX_LABEL) {
    refusals.push(`A label is at most ${MAX_LABEL} characters.`);
  }

  const approvers = cleanApprovers(draft.approvers);
  if (approvers.length === 0) {
    refusals.push("A rule needs at least one user or team who may approve.");
  }

  for (const approver of approvers) {
    const exists =
      approver.kind === "user"
        ? await context.userExists(approver.subject)
        : await context.teamExists(approver.subject);
    if (!exists) {
      refusals.push(
        approver.kind === "user"
          ? `No user ${JSON.stringify(approver.subject)} exists.`
          : `No team ${JSON.stringify(approver.subject)} exists in this installation.`,
      );
    }
  }

  if (mode === "exclusive") {
    if (draft.optional === true) {
      refusals.push(
        "An exclusive rule cannot be optional: the paths it claims would have no requirement.",
      );
    }
    if (approvers.length === 0) {
      refusals.push(
        "An exclusive rule that leaves its paths with no requirement would uncover them.",
      );
    }
    if (pattern !== "" && !patternIsImpossible(pattern) && !patternIsClosing(pattern)) {
      refusals.push(
        `The exclusive pattern ${JSON.stringify(draft.pattern)} would leave paths under ` +
          `${JSON.stringify(literalPrefix(pattern) || ".")} uncovered; end it with /** or /.`,
      );
    }
  }

  if (context.teamMembers) {
    for (const approver of approvers) {
      if (approver.kind !== "team") continue;
      const members = await context.teamMembers(approver.subject);
      if (members && members.length < draft.count) {
        refusals.push(
          `${JSON.stringify(approver.subject)} has ${members.length} member(s), fewer than the ` +
            `${draft.count} approval(s) the rule requires, so it could never be satisfied.`,
        );
      }
    }
  }

  const siblings = (context.rules ?? []).filter(
    (candidate) => candidate !== draft && candidate.mode === "exclusive",
  );
  for (const sibling of siblings) {
    const claim = literalPrefix(pattern);
    if (claim !== "" && literalPrefix(sibling.pattern) === claim) {
      refusals.push(
        `Two exclusive rules claim ${JSON.stringify(claim)}; only one can be the rule for those paths.`,
      );
    }
  }

  return refusals;
}

/** Validates a whole write: the floor and every rule, as one setting. */
export async function validateApprovalRuleSet(
  input: { floor: number; rules: ApprovalRuleDraft[] },
  context: ApprovalValidationContext,
): Promise<string[]> {
  const refusals: string[] = [];
  if (!Number.isInteger(input.floor) || input.floor < 0 || input.floor > MAX_COUNT) {
    refusals.push(`The floor is between 0 and ${MAX_COUNT}.`);
  }
  const seen = new Set<string>();
  for (const draft of input.rules) {
    if (draft.mode === "floor") {
      refusals.push("The floor is set once as a count, not as a rule.");
      continue;
    }
    if (draft.id !== undefined) {
      if (seen.has(draft.id)) refusals.push(`Rule id ${JSON.stringify(draft.id)} appears twice.`);
      seen.add(draft.id);
    }
    refusals.push(...(await validateApprovalRule(draft, { ...context, rules: input.rules })));
  }
  return [...new Set(refusals)];
}
