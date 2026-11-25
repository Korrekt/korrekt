import {
  FLOOR_CAPACITY,
  type ApprovalRuleApprover,
  type ApprovalRuleDraft,
  type ApprovalRuleMode,
  type ApprovalRuleStore,
} from "../../../policy/approval-rules";
import type { ApprovalRequirement } from "../../../policy/approvals";
import type { ProtectionRecord, PullRecord, RepoStore } from "../../../store/types";
import type { ApiContext, ApiDeps } from "../helpers";

/** The deployment may attach the store explicitly; otherwise it is derived (see the policy module). */
export interface ApprovalRuleDeps extends ApiDeps {
  approvalRules?: ApprovalRuleStore;
}

export async function readJson(c: ApiContext): Promise<Record<string, any> | undefined> {
  try {
    const value = (await c.req.json()) as unknown;
    return typeof value === "object" && value !== null ? (value as Record<string, any>) : undefined;
  } catch {
    return undefined;
  }
}

export function pullNumber(c: ApiContext): number | undefined {
  const value = Number(c.req.param("number"));
  return Number.isInteger(value) && value > 0 ? value : undefined;
}

export async function findPull(repo: RepoStore, number: number): Promise<PullRecord | undefined> {
  return await repo.pulls.get(String(number));
}

export async function protectionFor(
  repo: RepoStore,
  refname: string,
): Promise<ProtectionRecord | undefined> {
  return (await repo.protections.list()).find((rule) =>
    rule.pattern.endsWith("*")
      ? refname.startsWith(rule.pattern.slice(0, -1))
      : rule.pattern === refname,
  );
}

export function ruleJson(rule: {
  id: string;
  pattern: string;
  mode: ApprovalRuleMode;
  count: number;
  optional: boolean;
  label?: string;
  approvers: ApprovalRuleApprover[];
}) {
  return {
    id: rule.id,
    pattern: rule.pattern,
    mode: rule.mode,
    count: rule.count,
    optional: rule.optional,
    ...(rule.label ? { label: rule.label } : {}),
    approvers: rule.approvers.map((approver) => ({
      kind: approver.kind,
      subject: approver.subject,
    })),
    capacity: `rule:${rule.id}`,
  };
}

/** Accepts `{kind, subject}` and the shorter `user:login` / `team:group/slug`. */
export function parseApprovers(value: unknown): ApprovalRuleApprover[] {
  if (!Array.isArray(value)) return [];
  const approvers: ApprovalRuleApprover[] = [];
  for (const entry of value) {
    if (typeof entry === "string") {
      const match = /^(user|team):(.+)$/.exec(entry.trim());
      if (match?.[1] === "user" || match?.[1] === "team") {
        approvers.push({ kind: match[1], subject: (match[2] ?? "").trim() });
      }
      continue;
    }
    if (typeof entry !== "object" || entry === null) continue;
    const candidate = entry as { kind?: unknown; subject?: unknown };
    if (candidate.kind !== "user" && candidate.kind !== "team") continue;
    if (typeof candidate.subject !== "string") continue;
    approvers.push({ kind: candidate.kind, subject: candidate.subject.trim() });
  }
  return approvers;
}

export function parseRules(value: unknown): ApprovalRuleDraft[] {
  if (!Array.isArray(value)) return [];
  const drafts: ApprovalRuleDraft[] = [];
  for (const entry of value) {
    if (typeof entry !== "object" || entry === null) continue;
    const candidate = entry as Record<string, any>;
    const mode = candidate.mode;
    if (mode !== "path" && mode !== "fallback" && mode !== "exclusive" && mode !== "floor") {
      continue;
    }
    drafts.push({
      ...(typeof candidate.id === "string" ? { id: candidate.id } : {}),
      pattern: typeof candidate.pattern === "string" ? candidate.pattern : "",
      mode,
      count: Number(candidate.count),
      ...(typeof candidate.optional === "boolean" ? { optional: candidate.optional } : {}),
      ...(typeof candidate.label === "string" ? { label: candidate.label } : {}),
      approvers: parseApprovers(candidate.approvers),
    });
  }
  return drafts;
}

export function floorFrom(body: Record<string, any>): number {
  const value = body.floor ?? body.required_approving_review_count ?? 0;
  return Number(value);
}

export function legacyRequirement(requirement: ApprovalRequirement) {
  return {
    key: requirement.kind === "count" ? FLOOR_CAPACITY : `legacy:${requirement.label}`,
    kind: requirement.kind === "count" ? "floor" : "rule",
    mode: requirement.kind === "count" ? "floor" : "path",
    label: requirement.label,
    need: requirement.need,
    have: requirement.have,
    optional: false,
    blocking: true,
    satisfied: requirement.satisfied,
    approvers: [],
    satisfiedBy: [],
    viewerEligible: true,
  };
}
