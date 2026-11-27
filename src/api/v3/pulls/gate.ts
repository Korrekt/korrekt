import { MergeRefused, approvalRefusal } from "../../../policy/merge";
import {
  activeReviewHolds,
  approvedReviewers,
  evaluateApprovals,
  type ApprovalRequirement,
} from "../../../policy/approvals";
import { evaluatePullApprovals, type RequirementState } from "../../../policy/approval-rules";
import { contextResults, unsatisfiedChecks } from "../../../policy/checks";
import type { PullRecord, RepoStore } from "../../../store/types";
import { type ApiDeps } from "../helpers";

import {
  holdMessage,
  protectionFor,
  pullThreads,
  threadRequirement,
  threadsMessage,
} from "./rules";
import { branchSha } from "./shared";

/**
 * Why the gate answered what it answered.
 *
 * `state` is REST's coarse vocabulary (`clean`, `blocked`, `dirty`, `unknown`); GraphQL needs
 * GitHub's finer one, and the two fields must not be derived twice. The reason is the same
 * evaluation, named — it changes no REST response, because every route reads only
 * `mergeable`, `state`, `message` and `requirements`. The order is the order the gate
 * refuses in, which is the order a blocked merge's sentences appear (0102).
 */
export type MergeabilityReason =
  | "clean"
  | "merged"
  | "closed"
  | "cross-repository"
  | "base-missing"
  | "behind"
  | "hold"
  | "approvals"
  | "threads"
  | "checks-failing"
  | "checks-pending";

/** GitHub's `PullRequestReviewDecision`, in the same words. */
export type ReviewDecision = "APPROVED" | "CHANGES_REQUESTED" | "REVIEW_REQUIRED";

export interface MergeabilityStatus {
  mergeable: boolean;
  state: string;
  reason: MergeabilityReason;
  message: string;
  requirements: Array<ApprovalRequirement | RequirementState>;
  /** What reviews decided, independent of checks and of whether the gate is blocked. */
  reviewDecision: ReviewDecision | null;
}

/** The one merge gate (D41): REST, GraphQL and the merge queue all read this answer. */
export async function mergeability(
  deps: ApiDeps,
  key: string,
  repo: RepoStore,
  pull: PullRecord,
): Promise<MergeabilityStatus> {
  if (pull.state !== "open") {
    return {
      mergeable: false,
      state: pull.state === "merged" ? "unknown" : "dirty",
      reason: pull.state === "merged" ? "merged" : "closed",
      message: pull.state === "merged" ? "Already merged" : "Pull request is closed",
      requirements: [],
      reviewDecision: null,
    };
  }

  // The hold is a fact about the pull, not about the base branch, so it is read before
  // the answers that need the substrate: a pull that is "behind" still says somebody
  // asked for changes.
  const reviews = await repo.reviews.list();
  const holds = activeReviewHolds({ pull, reviews });
  const holdDecision: ReviewDecision | null = holds.length > 0 ? "CHANGES_REQUESTED" : null;

  // A head in another repository cannot be merged here: a squash merge reads the head's tree
  // and diff inside the target repository (D21), and this repository stores neither. The
  // answer names the repository instead of failing later on a missing object.
  if (pull.headRepo && pull.headRepo !== key) {
    return {
      mergeable: false,
      state: "blocked",
      reason: "cross-repository",
      message: `The head of this pull request is in ${pull.headRepo}; merging across repositories is not supported here. Merge it from a checkout.`,
      requirements: [],
      reviewDecision: holdDecision,
    };
  }

  const targetTip = await branchSha(deps, key, pull.baseRef);
  if (!targetTip) {
    return {
      mergeable: false,
      state: "dirty",
      reason: "base-missing",
      message: "The base branch no longer exists",
      requirements: [],
      reviewDecision: holdDecision,
    };
  }

  const upToDate = await deps.enroute.isAncestor(key, targetTip, pull.headSha);

  const rule = await protectionFor(repo, `refs/heads/${pull.baseRef}`);

  // 0102: where the branch requires resolved threads, the conversation is one more
  // requirement. It is read with the approvals so the pane lists it on every answer, and
  // refused below so the sentence a blocked merge shows still names the review first.
  const conversations = await pullThreads(repo, pull, rule);

  // The per-path rule set (0034) is the model when the deployment has one. The
  // legacy branch rule remains the answer for an installation that has not
  // turned approval rules on, so no repository loses its gate on upgrade.
  const approval = await evaluatePullApprovals(deps, key, pull);
  let requirements: Array<ApprovalRequirement | RequirementState>;
  let required: boolean;
  let approvalRefused: MergeRefused | undefined;
  if (approval) {
    requirements = approval.requirements;
    // A requirement that applies to this pull is what makes reviews mandatory for it; an
    // optional rule never does (0076).
    required = approval.requirements.some((requirement) => requirement.blocking);
    approvalRefused = approvalRefusal(approval);
  } else {
    const evaluation = await evaluateApprovals({
      rule,
      pull,
      reviews,
      team: (id) => deps.store.teams.get(id),
    });
    requirements = evaluation.requirements;
    required = (rule?.requiredApprovals ?? 0) > 0 || (rule?.approvalRules ?? []).length > 0;
    approvalRefused = evaluation.satisfied ? undefined : new MergeRefused(405, evaluation.message);
  }

  // 0102: listed with the approvals so the pane draws it like one. It does not make
  // reviews required — `required` is the approvals' answer alone.
  if (conversations) {
    requirements.push(threadRequirement(conversations));
  }

  const approved = approvedReviewers({
    pull,
    reviews,
    dismissStale: rule?.dismissStale ?? true,
  });
  // Required reviews that are satisfied are APPROVED even when a check is about to
  // refuse the merge: the decision is about reviews, not about the merge.
  const reviewDecision: ReviewDecision | null = required
    ? approvalRefused
      ? "REVIEW_REQUIRED"
      : "APPROVED"
    : (holdDecision ?? (approved.size > 0 ? "APPROVED" : null));

  // A behind branch is the first thing to fix, so its sentence wins over policy — but the
  // review decision is still the reviews' answer, not the merge's.
  if (!upToDate) {
    return {
      mergeable: false,
      state: "blocked",
      reason: "behind",
      message: "The head branch is behind the base branch; update it and push again",
      requirements,
      reviewDecision: holdDecision ?? reviewDecision,
    };
  }

  // 0076: a hold blocks where a review requirement does. A branch that requires no review
  // still merges; the hold is shown by `reviewDecision` and the conversation, not enforced.
  if (required && holds.length > 0) {
    return {
      mergeable: false,
      state: "blocked",
      reason: "hold",
      message: holdMessage(holds),
      requirements,
      reviewDecision: "CHANGES_REQUESTED",
    };
  }

  if (approvalRefused) {
    return {
      mergeable: false,
      state: "blocked",
      reason: "approvals",
      message: approvalRefused.message,
      requirements,
      reviewDecision: "REVIEW_REQUIRED",
    };
  }

  // 0102: a branch may require that every conversation is closed. It sits after the
  // approvals refusal and before the checks refusal because an unmet approval is the older
  // promise and the sentence a blocked merge has always shown; a check can be passing while
  // somebody's question is still open, and then this is the only true refusal left.
  if (conversations && conversations.unresolved.length > 0) {
    return {
      mergeable: false,
      state: "blocked",
      reason: "threads",
      message: threadsMessage(conversations.unresolved),
      requirements,
      reviewDecision,
    };
  }

  // Required checks (D38) are as much a gate as a review, and a check with no result at
  // all blocks: silence is exactly what a required check is for.
  //
  // The branch's real tip is what gets gated, not `pull.headSha`: a push that the hook did
  // not see yet leaves the record stale, and gating the stale commit would let a new push
  // through on an old green build.
  const actualHead = (await branchSha(deps, key, pull.headRef)) ?? pull.headSha;
  const unsatisfied = await unsatisfiedChecks(repo, actualHead, rule?.requiredStatusChecks);
  if (unsatisfied.length > 0) {
    // GitHub separates a check that failed from one that has not answered: `UNSTABLE` versus
    // `BLOCKED`. The gate refuses both, so the distinction is read here once rather than
    // recomputed by whoever asks in GitHub's vocabulary.
    const results = await contextResults(repo, actualHead);
    const failing = unsatisfied.some((name) => results.get(name)?.state === "failure");
    return {
      mergeable: false,
      state: "blocked",
      reason: failing ? "checks-failing" : "checks-pending",
      message:
        unsatisfied.length === 1
          ? `Required check “${unsatisfied[0]}” has not passed on ${actualHead.slice(0, 7)}`
          : `Required checks have not passed: ${unsatisfied.join(", ")}`,
      requirements,
      reviewDecision,
    };
  }

  return {
    mergeable: true,
    state: "clean",
    reason: "clean",
    message: "Ready to merge",
    requirements,
    reviewDecision,
  };
}
