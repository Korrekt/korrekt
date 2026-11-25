/**
 * Per-path approval requirements (0027, 0034).
 *
 * The model has three kinds of requirement and one evaluation:
 *
 * - the **floor** always applies and counts distinct approvers across the pull;
 * - **path** rules stack, broad to specific, for every path they match (0028);
 * - the **fallback** applies only when no path rule matched any changed file.
 *
 * A rule may be `optional` (requested, never blocking) or `exclusive` (for its
 * paths it is the only applicable rule). A push dismisses only the approvals
 * whose rule matched a path it changed (0037).
 *
 * One approval is evidence for one requirement (0030): a satisfaction names its
 * capacity, and the store keeps one row per person per pull so switching
 * capacity moves the approval instead of adding one.
 *
 * This is also where the rules are *stored*, because the table lives in
 * `0002-approvals.sql` and there is no generic collection for it: `approvalStoreFor`
 * finds an explicitly configured store, and otherwise builds one over the same
 * rqlite endpoint the store already speaks to.
 */

export type {
  ApprovalApproverKind,
  ApprovalDiffDeps,
  ApprovalEvaluation,
  ApprovalPull,
  ApprovalRule,
  ApprovalRuleApprover,
  ApprovalRuleDraft,
  ApprovalRuleMode,
  ApprovalRuleStore,
  ApprovalSatisfaction,
  ApprovalValidationContext,
  EvaluateOptions,
  RequirementState,
} from "./types";
export {
  FLOOR_CAPACITY,
  capacityForRule,
  compilePattern,
  normalizePath,
  patternIsClosing,
  patternIsImpossible,
  patternMatches,
} from "./shared";
export { evaluateApprovalRules, isEligibleFor } from "./evaluate";
export { validateApprovalRule, validateApprovalRuleSet } from "./validate";
export { createApprovalRuleStore } from "./store";
export { approvalStoreFor, type ApprovalStoreHost } from "./resolve";
export {
  chooseCapacity,
  dismissOnPush,
  evaluatePullApprovals,
  loadTeamLookup,
  pullChangedPaths,
} from "./pull";
