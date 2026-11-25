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

/** One reviewer's standing objection to the pull (0076). */
export interface ReviewHold {
  reviewId: string;
  login: string;
  /** The commit the hold was written against. */
  commitId: string;
  submittedAt: number;
  body: string;
}

/**
 * The holds in force on a pull (0076).
 *
 * A reviewer's verdict is their newest decisive review: a comment does not replace an
 * approval or a request for changes. A dismissal ends the verdict and does not revive an
 * earlier one, so the reviewer has to review again.
 *
 * A push does not clear a hold. 0037 carries the floor's approvals across a push, so
 * clearing the hold there would let a commit nobody reviewed merge on an approval written
 * against its predecessor. Only the reviewer's own approval or an explicit dismissal ends
 * it, which is also GitHub's rule.
 */
export function activeReviewHolds(input: {
  pull: Approvable;
  reviews: ReviewRecord[];
}): ReviewHold[] {
  const latest = new Map<string, ReviewRecord>();
  for (const review of input.reviews) {
    if (review.pullNumber !== input.pull.number) continue;
    if (review.state === "commented") continue;
    if (review.author.login === input.pull.author.login) continue;
    const current = latest.get(review.author.login);
    if (!current || review.submittedAt >= current.submittedAt) {
      latest.set(review.author.login, review);
    }
  }
  return [...latest.values()]
    .filter((review) => review.state === "changes_requested" && review.dismissedAt === undefined)
    .map((review) => ({
      reviewId: review.id,
      login: review.author.login,
      commitId: review.commitId,
      submittedAt: review.submittedAt,
      body: review.body,
    }));
}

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
    if (review.dismissedAt !== undefined) continue;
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
