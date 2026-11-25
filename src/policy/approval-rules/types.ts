/**
 * The rule model, the evaluation result, and the store interface (0027, 0030, 0034).
 */

import type { PullRecord, Store, TeamRecord } from "../../store/types";

export type ApprovalRuleMode = "floor" | "fallback" | "path" | "exclusive";
export type ApprovalApproverKind = "user" | "team";

export interface ApprovalRuleApprover {
  kind: ApprovalApproverKind;
  /** A login for a user, a `group/slug` id for a team. */
  subject: string;
}

export interface ApprovalRule {
  id: string;
  /** Repository key. A rule set is per repository and every branch inherits it (0033). */
  scope: string;
  /** Repository-relative glob. Empty for the floor. */
  pattern: string;
  mode: ApprovalRuleMode;
  count: number;
  optional: boolean;
  label?: string;
  approvers: ApprovalRuleApprover[];
  createdAt: number;
  updatedAt: number;
}

export interface ApprovalSatisfaction {
  scope: string;
  pullNumber: number;
  ruleId?: string;
  approver: string;
  /** `floor` or `rule:<id>`. */
  capacity: string;
  headSha: string;
  satisfiedAt: number;
}

export interface RequirementState {
  /** `floor` or `rule:<id>`: the value a review carries as its capacity. */
  key: string;
  kind: "floor" | "rule";
  ruleId?: string;
  mode: ApprovalRuleMode;
  label: string;
  /** The pattern that produced it, for the merge box. */
  path?: string;
  need: number;
  have: number;
  optional: boolean;
  /** `false` for an optional rule: it is shown but never blocks. */
  blocking: boolean;
  satisfied: boolean;
  approvers: ApprovalRuleApprover[];
  satisfiedBy: string[];
  viewerEligible: boolean;
}

export interface ApprovalEvaluation {
  satisfied: boolean;
  requirements: RequirementState[];
  message: string;
  floor: number;
}

export interface EvaluateOptions {
  rules: ApprovalRule[];
  changedPaths: string[];
  satisfactions: ApprovalSatisfaction[];
  headSha: string;
  /**
   * A truncated diff cannot prove a path was untouched, so every path rule
   * applies. Failing closed is the only safe reading of "we do not know".
   */
  truncated?: boolean;
  /** Defaults to true; a repository may keep approvals across pushes (0037). */
  dismissStale?: boolean;
  team?: (id: string) => TeamRecord | undefined;
  viewer?: string;
}

export interface ApprovalRuleDraft {
  id?: string;
  pattern: string;
  mode: ApprovalRuleMode;
  count: number;
  optional?: boolean;
  label?: string;
  approvers: ApprovalRuleApprover[];
}

export interface ApprovalValidationContext {
  userExists(login: string): boolean | Promise<boolean>;
  teamExists(id: string): boolean | Promise<boolean>;
  teamMembers?(id: string): string[] | undefined | Promise<string[] | undefined>;
  /** The other rules being written, so exclusivity can be checked as a set. */
  rules?: ApprovalRuleDraft[];
}

export interface ApprovalRuleStore {
  loadRules(scope: string): Promise<ApprovalRule[]>;
  /** Replaces the whole rule set in one transaction. */
  replaceRules(
    scope: string,
    input: { floor: number; rules: ApprovalRuleDraft[] },
  ): Promise<ApprovalRule[]>;
  deleteRules(scope: string): Promise<void>;
  listSatisfactions(scope: string, pullNumber: number): Promise<ApprovalSatisfaction[]>;
  /** One row per person per pull: this moves a capacity rather than adding one. */
  putSatisfaction(satisfaction: ApprovalSatisfaction): Promise<void>;
  deleteSatisfaction(scope: string, pullNumber: number, approver: string): Promise<void>;
  /** Dismisses the named capacities and returns how many rows went away. */
  dismissSatisfactions(scope: string, pullNumber: number, capacities: string[]): Promise<number>;
  /**
   * Moves the surviving satisfactions onto a new head after a push that did not
   * touch their paths. Being a statement about the same pull, the approval still
   * holds; without this every push would look stale (0037).
   */
  carrySatisfactions(scope: string, pullNumber: number, headSha: string): Promise<number>;
}

export interface ApprovalDiffDeps {
  enroute: {
    findMergeBases(
      key: string,
      commitA: string,
      commitB: string,
    ): Promise<{ baseCommitIds: string[] }>;
    diffCommit(
      key: string,
      commitId: string,
      baseCommitId?: string,
    ): Promise<{ changes: Array<{ path: string }>; truncated: boolean }>;
  };
  store: Store;
  approvalRules?: ApprovalRuleStore;
  now?: () => number;
}

export type ApprovalPull = Pick<PullRecord, "number" | "headSha" | "baseSha" | "baseRef"> &
  Partial<Pick<PullRecord, "headRepo">>;
