/** The CI push policy itself (0046): what "CI may push" means, and the decision on one ref. */

import type { RefCommand } from "../../enroute/hooks/codec";
import type { JobCapabilityClaim } from "../../enroute/hooks/token";

export interface CiPushRule {
  /**
   * The ref the *job* builds, or a prefix ending in `*`. A `pull_request` job builds
   * `refs/heads/<head>`, so a rule naming `refs/heads/main` excludes it by construction.
   */
  from: string;
  /** The refs this rule lets the job push, exact or a prefix ending in `*`. */
  to: string[];
  /**
   * When true, the job's own ref must have been protected when its capability was minted.
   * This is how "a trusted branch may publish" is said without naming the branch twice.
   */
  requireProtected?: boolean;
}

export interface CiPushPolicy {
  rules: CiPushRule[];
  /** A CI delete is a data loss; it is opt-in, per repository. */
  allowDelete?: boolean;
  /** A force-push rewrites history; it is opt-in, per repository. */
  allowForce?: boolean;
}

/** What "no policy" means on the push path: CI may push nothing. */
export const DENY_ALL_CI_PUSH: CiPushPolicy = { rules: [] };

const POLICY_KEYS = new Set(["rules", "allowDelete", "allowForce"]);
const RULE_KEYS = new Set(["from", "to", "requireProtected"]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** An exact refname, or a prefix ending in `*`. Nothing else is a pattern. */
function pattern(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.startsWith("refs/") &&
    value.length <= 1000 &&
    // A pattern with an interior `*` would read as a glob and silently match more than the
    // author meant; only a trailing `*` is understood.
    !value.slice(0, -1).includes("*")
  );
}

/**
 * Reads a policy document, refusing anything this version does not understand.
 *
 * Unknown keys are refused rather than ignored for the same reason the pipeline format
 * refuses them (0042): a typo that silently widens or narrows what CI may push is worse
 * than an error at configuration time.
 */
export function parseCiPushPolicy(value: unknown): CiPushPolicy | undefined {
  if (!isRecord(value)) return undefined;
  if (Object.keys(value).some((key) => !POLICY_KEYS.has(key))) return undefined;

  const rawRules = value.rules;
  if (!Array.isArray(rawRules)) return undefined;

  const rules: CiPushRule[] = [];
  for (const raw of rawRules) {
    if (!isRecord(raw)) return undefined;
    if (Object.keys(raw).some((key) => !RULE_KEYS.has(key))) return undefined;
    if (!pattern(raw.from)) return undefined;
    if (!Array.isArray(raw.to) || raw.to.length === 0) return undefined;
    if (!raw.to.every(pattern)) return undefined;
    if (raw.requireProtected !== undefined && typeof raw.requireProtected !== "boolean") {
      return undefined;
    }
    rules.push({
      from: raw.from,
      to: [...new Set(raw.to as string[])],
      ...(raw.requireProtected === true ? { requireProtected: true } : {}),
    });
  }

  if (value.allowDelete !== undefined && typeof value.allowDelete !== "boolean") return undefined;
  if (value.allowForce !== undefined && typeof value.allowForce !== "boolean") return undefined;

  return {
    rules,
    ...(value.allowDelete === true ? { allowDelete: true } : {}),
    ...(value.allowForce === true ? { allowForce: true } : {}),
  };
}

function matches(pattern: string, refname: string): boolean {
  return pattern.endsWith("*") ? refname.startsWith(pattern.slice(0, -1)) : pattern === refname;
}

/**
 * Whether a ref was protected when a capability was minted.
 *
 * The default branch counts even without an explicit rule: every instance treats it as the
 * branch you may not rewrite by accident, and a policy that said "protected refs only"
 * would otherwise let a job on `main` through on a repository nobody had configured.
 */
export function isProtectedRef(
  rules: Array<{ pattern: string }>,
  refname: string,
  defaultBranch?: string,
): boolean {
  if (defaultBranch !== undefined) {
    const asRef = defaultBranch.startsWith("refs/") ? defaultBranch : `refs/heads/${defaultBranch}`;
    if (refname === asRef) return true;
  }
  return rules.some((rule) => matches(rule.pattern, refname));
}

export interface CiPushDecision {
  judgement: "JUDGEMENT_ALLOW" | "JUDGEMENT_REFUSE";
  reason?: string;
}

/**
 * Whether one ref command of a capability's push may land.
 *
 * Pure, so the policy can be tested without a store, a hook or a clock. The caller has
 * already applied branch protection (0046: CI is not a bypass), so this only answers the
 * CI-specific question.
 */
export function judgeCiPush(
  policy: CiPushPolicy | undefined,
  capability: JobCapabilityClaim,
  command: RefCommand,
): CiPushDecision {
  const refuse = (reason: string): CiPushDecision => ({
    judgement: "JUDGEMENT_REFUSE",
    reason,
  });

  if (!policy || policy.rules.length === 0) {
    return refuse(`CI may not push to ${command.refname}: this repository has no CI push policy`);
  }

  const rule = policy.rules.find(
    (candidate) =>
      matches(candidate.from, capability.ref) &&
      candidate.to.some((target) => matches(target, command.refname)) &&
      (candidate.requireProtected !== true || capability.refProtected),
  );
  if (!rule) {
    return refuse(
      `CI may not push ${command.refname} from ${capability.ref}` +
        `${capability.refProtected ? " (protected)" : ""}`,
    );
  }

  if (command.newObjectId === undefined && policy.allowDelete !== true) {
    return refuse(`CI may not delete ${command.refname}`);
  }
  if (command.force && policy.allowForce !== true) {
    return refuse(`CI may not force-push ${command.refname}`);
  }

  return { judgement: "JUDGEMENT_ALLOW" };
}
