import type { ProtectionRecord, PullRecord, ReviewRecord, TeamRecord } from "../store/types";

/**
 * Review requirements (D33).
 *
 * The flat count is GitHub's `required_approving_review_count`. Team rules are additive:
 * every rule must be satisfied on top of the count, and a rule that names a team nobody
 * can resolve is a failed rule, not a skipped one — failing closed is the only safe way
 * for a permission record to go stale.
 */

export interface TeamApprovalRule {
  /** Team ids of the form `group/slug`. */
  teams: string[];
  minApprovals: number;
}

export interface ApprovalRequirement {
  kind: "count" | "team";
  /** Human sentence for the requirements list. */
  label: string;
  /** The audience, for a short "needs one more from …" message. */
  from?: string;
  need: number;
  have: number;
  satisfied: boolean;
}

export interface ApprovalEvaluation {
  satisfied: boolean;
  requirements: ApprovalRequirement[];
  message: string;
}

type Approvable = Pick<PullRecord, "number" | "author" | "headSha">;

/** Distinct people who approved this exact head, never the author. */
export function approvedReviewers(input: {
  pull: Approvable;
  reviews: ReviewRecord[];
  dismissStale: boolean;
}): Set<string> {
  const approvers = new Set<string>();
  for (const review of input.reviews) {
    if (review.pullNumber !== input.pull.number) continue;
    if (review.state !== "approved") continue;
    if (review.author.login === input.pull.author.login) continue;
    if (input.dismissStale && review.commitId !== input.pull.headSha) continue;
    approvers.add(review.author.login);
  }
  return approvers;
}

const plural = (count: number, singular: string, pluralForm: string) =>
  `${count} ${count === 1 ? singular : pluralForm}`;

export async function evaluateApprovals(input: {
  rule: ProtectionRecord | undefined;
  pull: Approvable;
  reviews: ReviewRecord[];
  team?: (id: string) => TeamRecord | undefined | Promise<TeamRecord | undefined>;
}): Promise<ApprovalEvaluation> {
  const rule = input.rule;
  const approvers = approvedReviewers({
    pull: input.pull,
    reviews: input.reviews,
    dismissStale: rule?.dismissStale ?? true,
  });

  const requirements: ApprovalRequirement[] = [];

  const required = rule?.requiredApprovals ?? 0;
  if (required > 0) {
    requirements.push({
      kind: "count",
      label: plural(required, "approving review", "approving reviews"),
      need: required,
      have: approvers.size,
      satisfied: approvers.size >= required,
    });
  }

  for (const approval of rule?.approvalRules ?? []) {
    const need = Math.max(1, approval.minApprovals);
    const resolved = await Promise.all(
      approval.teams.map(async (id) => ({ id, record: await input.team?.(id) })),
    );
    const missing = resolved.filter((team) => !team.record);
    const names = resolved.map((team) => `@${team.id}`).join(" or ");

    const members = new Set<string>();
    for (const team of resolved) {
      for (const login of team.record?.members ?? []) members.add(login);
    }
    const have = [...approvers].filter((login) => members.has(login)).length;

    requirements.push({
      kind: "team",
      label: missing.length
        ? `${plural(need, "approval", "approvals")} from ${names} — team missing`
        : `${plural(need, "approval", "approvals")} from ${names}`,
      from: names,
      need,
      have,
      // A rule whose teams cannot be resolved blocks the merge. Silence would mean a
      // deleted team quietly dropped a review gate.
      satisfied: missing.length === 0 && have >= need,
    });
  }

  const unmet = requirements.filter((requirement) => !requirement.satisfied);
  return {
    satisfied: unmet.length === 0,
    requirements,
    message:
      unmet.length === 0
        ? "Ready to merge"
        : unmet
            .map((requirement) => {
              const missing = requirement.need - requirement.have;
              return requirement.kind === "count"
                ? `Needs ${plural(missing, "more approving review", "more approving reviews")}`
                : `Needs ${plural(missing, "more approval", "more approvals")} from ${requirement.from}`;
            })
            .join("; "),
  };
}
