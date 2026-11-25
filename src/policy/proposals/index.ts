/**
 * Proposal branches: what replaced forks (0049–0057).
 *
 * A proposal is one branch under `refs/heads/pr/<owner>/<name>` and exactly one pull
 * request (0050, 0054). Who may push into that namespace is decided before anything
 * lands, in `src/enroute/hooks/authorize.ts`; this module owns what a proposal *is*: the
 * draft a first push creates, the head a later push records, the closing a deleted branch
 * causes, and the quota and idle sweep (0053, 0056).
 *
 * Everything here runs on `post_receive`, which Enroute delivers best effort and at most
 * once. Nothing can be refused there, so a failure is logged and the push stands — the
 * same contract as `src/ci/trigger.ts`, and the opposite of the hook's own fail-closed
 * rule, because there is nothing left to fail.
 */

export {
  PROPOSAL_IDLE_SECONDS,
  PROPOSAL_PREFIX,
  PROPOSAL_QUOTA,
  acceptsContributions,
  isProposalRef,
  listProposals,
  openProposalCount,
  proposalBranch,
  proposalOwner,
  proposalPulls,
  proposalRef,
  type ProposalSummary,
} from "./shared";
export type { ProposalPolicy, ProposalPolicyOptions, ProposalPush } from "./types";
export { deleteProposalBranch } from "./branch";
export { createProposalPolicy } from "./policy";
