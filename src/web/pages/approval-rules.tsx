import type { SettingsNavItem } from "./page-layout";

/**
 * The one settings rail, so a section added to one page is offered on every page. The
 * order follows the question a person arrives with: what this repository is, who may
 * write, what a merge needs, who may propose, what it tells other systems.
 */
export function repoSettingsItems(base: string): SettingsNavItem[] {
  return [
    { key: "general", label: "General", href: `${base}/settings/general` },
    { key: "access", label: "Access", href: `${base}/settings/access` },
    { key: "branches", label: "Branches", href: `${base}/settings/branches` },
    { key: "approvals", label: "Approval rules", href: `${base}/settings/approvals` },
    { key: "proposals", label: "Proposals", href: `${base}/settings/proposals` },
    { key: "webhooks", label: "Webhooks", href: `${base}/settings/webhooks` },
    { key: "danger", label: "Danger zone", href: `${base}/settings/danger` },
  ];
}

export interface ApprovalRuleRecord {
  id: string;
  pattern: string;
  mode: string;
  count: number;
  optional: boolean;
  label?: string;
  approvers: Array<{ kind: "user" | "team"; subject: string }>;
}

/** What a refused form comes back with, so the person does not retype the rule. */
export interface ApprovalRuleDraftInput {
  intent: "add" | "save";
  id?: string;
  pattern: string;
  mode: string;
  count: string;
  optional: boolean;
  label: string;
  approvers: string;
}

export function approverText(approvers: ApprovalRuleRecord["approvers"]): string {
  return approvers
    .map((approver) => (approver.kind === "team" ? approver.subject : `@${approver.subject}`))
    .join(", ");
}

/**
 * Every other rule travels with a form as values, because the API replaces the whole set
 * in one write (0032): editing one rule means re-stating the rest, including the floor.
 */
export function carriedRules(rules: ApprovalRuleRecord[], excludeId?: string): string {
  return JSON.stringify(
    rules
      .filter((rule) => rule.id !== excludeId)
      .map((rule) => ({
        id: rule.id,
        pattern: rule.pattern,
        mode: rule.mode,
        count: rule.count,
        optional: rule.optional,
        ...(rule.label ? { label: rule.label } : {}),
        approvers: rule.approvers,
      })),
  );
}

export const RULE_MODES: Array<{ value: string; label: string; hint: string }> = [
  { value: "path", label: "Path", hint: "Applies to every changed file the pattern matches." },
  {
    value: "fallback",
    label: "Fallback",
    hint: "Applies only when no path rule matches the changed files.",
  },
  {
    value: "exclusive",
    label: "Exclusive",
    hint: "Claims a directory: broader rules stop at it. End the pattern with /** or /.",
  },
];
