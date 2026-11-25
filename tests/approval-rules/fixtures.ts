import { afterEach } from "bun:test";

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  evaluateApprovalRules,
  type ApprovalRule,
  type ApprovalSatisfaction,
  type EvaluateOptions,
} from "../../src/policy/approval-rules";
import { createJsonlStore } from "../../src/store/store";
import type { Store, TeamRecord } from "../../src/store/types";

export const NOW = 1_700_000_000;
export const BASE = "a".repeat(40);
export const HEAD = "b".repeat(40);

export const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

export function jsonlStore(): Store {
  const dir = mkdtempSync(join(tmpdir(), "korrekt-approvals-"));
  dirs.push(dir);
  return createJsonlStore({ dataDir: dir, lock: false });
}

export function team(id: string, members: string[]): TeamRecord {
  const [group = "", slug = ""] = id.split("/");
  return {
    id,
    version: 1,
    group,
    slug,
    name: slug || id,
    description: "",
    members,
    maintainers: [],
    createdAt: NOW,
    updatedAt: NOW,
  };
}

export const TEAMS = new Map<string, TeamRecord>([
  ["acme/frontend", team("acme/frontend", ["alice", "dana"])],
  ["acme/backend", team("acme/backend", ["bob", "dana"])],
  ["acme/firewall", team("acme/firewall", ["frank"])],
  ["acme/infosec", team("acme/infosec", ["carol"])],
  ["acme/ca", team("acme/ca", ["carl", "cathy"])],
  ["acme/maintainers", team("acme/maintainers", ["mira"])],
]);

export const lookupTeam = (id: string) => TEAMS.get(id);

export let sequence = 0;
export function rule(overrides: Partial<ApprovalRule> & Pick<ApprovalRule, "mode">): ApprovalRule {
  sequence += 1;
  return {
    id: overrides.id ?? `rule-${sequence}`,
    scope: "acme/widgets",
    pattern: "",
    count: 1,
    optional: false,
    approvers: [],
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
    mode: overrides.mode,
  };
}

export function satisfaction(
  overrides: Partial<ApprovalSatisfaction> & Pick<ApprovalSatisfaction, "capacity">,
): ApprovalSatisfaction {
  return {
    scope: "acme/widgets",
    pullNumber: 7,
    approver: "alice",
    headSha: HEAD,
    satisfiedAt: NOW,
    ...overrides,
    capacity: overrides.capacity,
  };
}

export function evaluate(
  rules: ApprovalRule[],
  changedPaths: string[],
  satisfactions: ApprovalSatisfaction[],
  extra: Partial<EvaluateOptions> = {},
) {
  return evaluateApprovalRules({
    rules,
    changedPaths,
    satisfactions,
    headSha: HEAD,
    team: lookupTeam,
    ...extra,
  });
}

export function keys(evaluation: { requirements: Array<{ key: string }> }): string[] {
  return evaluation.requirements.map((requirement) => requirement.key);
}
