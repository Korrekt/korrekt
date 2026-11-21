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
 * This module is also where the rules are *stored*, because the table lives in
 * `0002-approvals.sql` and there is no generic collection for it: `approvalStoreFor`
 * finds an explicitly configured store, and otherwise builds one over the same
 * rqlite endpoint the store already speaks to. A JSONL store (tests) gets none,
 * and the legacy branch-protection evaluator keeps answering there.
 */

import { config } from "../config";
import { rqliteDriver, type SqlDriver, type SqlStatement, type SqlValue } from "../store/sql";
import type { PullRecord, Store, TeamRecord } from "../store/types";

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

export const FLOOR_CAPACITY = "floor";

export function capacityForRule(ruleId: string): string {
  return `rule:${ruleId}`;
}

const MAX_COUNT = 10;
const MAX_LABEL = 100;

// ── patterns ────────────────────────────────────────────────────────────────

/** Repository-relative, single slashes, no leading `./` or `/`. */
export function normalizePath(path: string): string {
  return path
    .trim()
    .replace(/^\.\//, "")
    .replace(/^\/+/, "")
    .replace(/\/{2,}/g, "/");
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * A pattern is a directory name, a directory prefix, or a glob where `**`
 * crosses slashes and `*` does not. A pattern without a wildcard names a
 * directory, so `tofu/backend` means everything beneath it.
 */
export function compilePattern(pattern: string): RegExp {
  let source = normalizePath(pattern);
  let directory = false;

  if (source === "") return /^$/;
  if (!source.includes("*")) directory = true;
  if (source.endsWith("/")) {
    source = source.replace(/\/+$/, "");
    directory = true;
  }

  let expression = "";
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index] ?? "";
    if (char !== "*") {
      expression += escapeRegex(char);
      continue;
    }
    const next = source[index + 1] ?? "";
    if (next === "*") {
      const after = source[index + 2] ?? "";
      if (after === "/") {
        // `**/` may match zero directories, so `**/*.ts` also covers a root file.
        expression += "(?:.*/)?";
        index += 2;
      } else {
        expression += ".*";
        index += 1;
      }
      continue;
    }
    expression += "[^/]*";
  }

  if (directory) expression = expression === "" ? ".*" : `${expression}/.*`;
  return new RegExp(`^${expression}$`);
}

export function patternMatches(pattern: string, path: string): boolean {
  const candidate = normalizePath(path);
  if (candidate === "") return false;
  return compilePattern(pattern).test(candidate);
}

/**
 * A pattern nothing can ever satisfy: empty, only slashes, a parent segment, or
 * a shape whose own literal example does not match it back.
 */
export function patternIsImpossible(pattern: string): boolean {
  const source = normalizePath(pattern).replace(/\/+$/, "");
  if (source === "") return true;
  if (source.includes("\\") || source.includes("//")) return true;
  if (source.split("/").some((segment) => segment === "" || segment === "." || segment === "..")) {
    return true;
  }
  if (source.replace(/[*\/]/g, "") === "") return false; // `**` and `*` can match something.
  if (!source.includes("*")) return false; // a bare directory name is a prefix

  const example = source
    .replace(/\*\*\//g, "probe/")
    .replace(/\*\*/g, "probe")
    .replace(/\*/g, "probe")
    .replace(/\/+$/, "");
  return !patternMatches(source, example === "" ? "probe" : example);
}

/**
 * An exclusive rule claims every path beneath its literal prefix. A partial
 * final segment (`src/*.ts`) would hand the rest of `src/` back to the broader
 * rules it just suppressed, leaving those paths with no requirement at all.
 */
export function patternIsClosing(pattern: string): boolean {
  const source = normalizePath(pattern).replace(/\/+$/, "");
  if (source === "" || source === "**" || source === "*") return true;
  if (!source.includes("*")) return true; // a bare directory name is a prefix
  return source.endsWith("/**") || source.endsWith("/*");
}

function literalPrefix(pattern: string): string {
  const source = normalizePath(pattern);
  const wildcard = source.indexOf("*");
  const literal = wildcard === -1 ? source : source.slice(0, wildcard);
  return literal.replace(/\/+$/, "");
}

function specificity(pattern: string): number {
  return literalPrefix(pattern).length * 1000 + pattern.length;
}

/** The most specific of several matching exclusive rules. */
function mostSpecific(rules: ApprovalRule[]): ApprovalRule {
  return [...rules].sort((left, right) => specificity(right.pattern) - specificity(left.pattern))[0]!;
}

// ── evaluation ──────────────────────────────────────────────────────────────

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

function plural(count: number, singular: string, pluralForm: string): string {
  return `${count} ${count === 1 ? singular : pluralForm}`;
}

function approverNames(rule: ApprovalRule, team: EvaluateOptions["team"]): string[] {
  return rule.approvers.map((approver) =>
    approver.kind === "team"
      ? (team?.(approver.subject)?.name ?? `@${approver.subject} missing`)
      : `@${approver.subject}`,
  );
}

function labelFor(
  rule: ApprovalRule,
  applicable: ApprovalRule[],
  team: EvaluateOptions["team"],
): string {
  if (rule.label) return rule.label;
  const names = approverNames(rule, team);
  const path = literalPrefix(rule.pattern);

  // The path is omitted when the same team appears once among the applicable
  // rules (0031); two requirements from one team stay distinguishable.
  const repeated = rule.approvers.some((approver) => {
    if (approver.kind !== "team") return false;
    return applicable.filter((candidate) =>
      candidate.approvers.some(
        (other) => other.kind === "team" && other.subject === approver.subject,
      ),
    ).length > 1;
  });

  const audience = names.join(", ");
  if (rule.mode === "fallback") return `${audience} (any path)`;
  if (!path) return audience;
  return repeated ? `${audience} (${path})` : audience;
}

function eligibleSet(rule: ApprovalRule, team: EvaluateOptions["team"]): Set<string> {
  const eligible = new Set<string>();
  for (const approver of rule.approvers) {
    if (approver.kind === "user") {
      eligible.add(approver.subject);
      continue;
    }
    for (const login of team?.(approver.subject)?.members ?? []) eligible.add(login);
  }
  return eligible;
}

export function isEligibleFor(
  requirement: RequirementState,
  login: string,
  team?: (id: string) => TeamRecord | undefined,
): boolean {
  if (requirement.kind === "floor") return true;
  return requirement.approvers.some((approver) =>
    approver.kind === "user"
      ? approver.subject === login
      : (team?.(approver.subject)?.members ?? []).includes(login),
  );
}

export function evaluateApprovalRules(input: EvaluateOptions): ApprovalEvaluation {
  const dismissStale = input.dismissStale ?? true;
  const team = input.team;
  const paths = input.changedPaths.map(normalizePath).filter((path) => path !== "");
  const truncated = input.truncated === true;

  const floorRule = input.rules
    .filter((rule) => rule.mode === "floor")
    .sort((left, right) => right.count - left.count)[0];
  const fallbackRules = input.rules.filter((rule) => rule.mode === "fallback");

  // Applicability is decided per changed path, then unioned: a narrow path
  // inherits its parents' rules, and an exclusive rule removes the broader ones
  // for the paths it matches (0028, 0034).
  const byRule = new Map<string, string[]>();
  let anyPathRuleMatched = false;
  const pathRules = input.rules.filter(
    (rule) => rule.mode === "path" || rule.mode === "exclusive",
  );

  if (truncated) {
    anyPathRuleMatched = pathRules.length > 0;
    for (const rule of pathRules) byRule.set(rule.id, paths);
  } else {
    for (const path of paths) {
      const exclusive = pathRules.filter(
        (rule) => rule.mode === "exclusive" && patternMatches(rule.pattern, path),
      );
      const chosen =
        exclusive.length > 0
          ? [mostSpecific(exclusive)]
          : pathRules.filter(
              (rule) => rule.mode === "path" && patternMatches(rule.pattern, path),
            );
      if (chosen.length > 0) anyPathRuleMatched = true;
      for (const rule of chosen) {
        const list = byRule.get(rule.id) ?? [];
        list.push(path);
        byRule.set(rule.id, list);
      }
    }
  }

  if (!anyPathRuleMatched) {
    for (const rule of fallbackRules) byRule.set(rule.id, paths);
  }

  const applicable = [...byRule.entries()]
    .map(([id, matched]) => ({
      rule: input.rules.find((candidate) => candidate.id === id),
      paths: matched,
    }))
    .filter((entry): entry is { rule: ApprovalRule; paths: string[] } => entry.rule !== undefined)
    .sort((left, right) => specificity(left.rule.pattern) - specificity(right.rule.pattern));

  const fresh = input.satisfactions.filter(
    (satisfaction) => !dismissStale || satisfaction.headSha === input.headSha,
  );
  const freshApprovers = new Set(fresh.map((satisfaction) => satisfaction.approver));

  const requirements: RequirementState[] = [];

  if (floorRule && floorRule.count > 0) {
    requirements.push({
      key: FLOOR_CAPACITY,
      kind: "floor",
      mode: "floor",
      label: plural(floorRule.count, "approving review", "approving reviews"),
      need: floorRule.count,
      have: freshApprovers.size,
      optional: false,
      blocking: true,
      satisfied: freshApprovers.size >= floorRule.count,
      approvers: [],
      satisfiedBy: [...freshApprovers].sort(),
      viewerEligible: input.viewer !== undefined,
    });
  }

  for (const { rule } of applicable) {
    const eligible = eligibleSet(rule, team);
    const satisfiedBy = [
      ...new Set(
        fresh
          .filter(
            (satisfaction) =>
              satisfaction.capacity === capacityForRule(rule.id) &&
              eligible.has(satisfaction.approver),
          )
          .map((satisfaction) => satisfaction.approver),
      ),
    ].sort();
    const requirement: RequirementState = {
      key: capacityForRule(rule.id),
      kind: "rule",
      ruleId: rule.id,
      mode: rule.mode,
      label: labelFor(rule, applicable.map((entry) => entry.rule), team),
      ...(rule.pattern ? { path: rule.pattern } : {}),
      need: rule.count,
      have: satisfiedBy.length,
      optional: rule.optional,
      blocking: !rule.optional,
      satisfied: satisfiedBy.length >= rule.count,
      approvers: rule.approvers.map((approver) => ({ ...approver })),
      satisfiedBy,
      viewerEligible: input.viewer !== undefined && eligible.has(input.viewer),
    };
    requirements.push(requirement);
  }

  const unmet = requirements.filter(
    (requirement) => requirement.blocking && !requirement.satisfied,
  );

  return {
    satisfied: unmet.length === 0,
    requirements,
    message:
      unmet.length === 0
        ? "Ready to merge"
        : unmet
            .map((requirement) => {
              const missing = requirement.need - requirement.have;
              return requirement.kind === "floor"
                ? `Needs ${plural(missing, "more approving review", "more approving reviews")}`
                : `Needs ${plural(missing, "more approval", "more approvals")} for ${requirement.label}`;
            })
            .join("; "),
    floor: floorRule?.count ?? 0,
  };
}

// ── validation ──────────────────────────────────────────────────────────────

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

const MODES: ReadonlySet<string> = new Set(["floor", "fallback", "path", "exclusive"]);

function cleanApprovers(value: ApprovalRuleApprover[]): ApprovalRuleApprover[] {
  const seen = new Set<string>();
  const clean: ApprovalRuleApprover[] = [];
  for (const approver of value) {
    if (approver.kind !== "user" && approver.kind !== "team") continue;
    const subject = approver.subject.trim();
    if (subject === "") continue;
    const key = `${approver.kind}:${subject}`;
    if (seen.has(key)) continue;
    seen.add(key);
    clean.push({ kind: approver.kind, subject });
  }
  return clean;
}

/** The messages a write is refused with, empty when the rule is acceptable. */
export async function validateApprovalRule(
  draft: ApprovalRuleDraft,
  context: ApprovalValidationContext,
): Promise<string[]> {
  const refusals: string[] = [];
  const mode = draft.mode;

  if (!MODES.has(mode)) {
    refusals.push(`${String(mode)} is not an approval rule mode.`);
    return refusals;
  }
  if (mode === "floor") {
    refusals.push("The floor is a count, not a rule; set it separately.");
    return refusals;
  }
  if (!Number.isInteger(draft.count) || draft.count < 1 || draft.count > MAX_COUNT) {
    refusals.push(`A rule needs at least one approval, at most ${MAX_COUNT}.`);
  }

  const pattern = normalizePath(draft.pattern);
  if (pattern === "") refusals.push("A pattern is required.");
  else if (patternIsImpossible(pattern)) {
    refusals.push(`The pattern ${JSON.stringify(draft.pattern)} cannot match any path.`);
  }

  if (draft.label !== undefined && draft.label.length > MAX_LABEL) {
    refusals.push(`A label is at most ${MAX_LABEL} characters.`);
  }

  const approvers = cleanApprovers(draft.approvers);
  if (approvers.length === 0) {
    refusals.push("A rule needs at least one user or team who may approve.");
  }

  for (const approver of approvers) {
    const exists =
      approver.kind === "user"
        ? await context.userExists(approver.subject)
        : await context.teamExists(approver.subject);
    if (!exists) {
      refusals.push(
        approver.kind === "user"
          ? `No user ${JSON.stringify(approver.subject)} exists.`
          : `No team ${JSON.stringify(approver.subject)} exists in this installation.`,
      );
    }
  }

  if (mode === "exclusive") {
    if (draft.optional === true) {
      refusals.push("An exclusive rule cannot be optional: the paths it claims would have no requirement.");
    }
    if (approvers.length === 0) {
      refusals.push(
        "An exclusive rule that leaves its paths with no requirement would uncover them.",
      );
    }
    if (pattern !== "" && !patternIsImpossible(pattern) && !patternIsClosing(pattern)) {
      refusals.push(
        `The exclusive pattern ${JSON.stringify(draft.pattern)} would leave paths under ` +
          `${JSON.stringify(literalPrefix(pattern) || ".")} uncovered; end it with /** or /.`,
      );
    }
  }

  if (context.teamMembers) {
    for (const approver of approvers) {
      if (approver.kind !== "team") continue;
      const members = await context.teamMembers(approver.subject);
      if (members && members.length < draft.count) {
        refusals.push(
          `${JSON.stringify(approver.subject)} has ${members.length} member(s), fewer than the ` +
            `${draft.count} approval(s) the rule requires, so it could never be satisfied.`,
        );
      }
    }
  }

  const siblings = (context.rules ?? []).filter(
    (candidate) => candidate !== draft && candidate.mode === "exclusive",
  );
  for (const sibling of siblings) {
    const claim = literalPrefix(pattern);
    if (
      claim !== "" &&
      literalPrefix(sibling.pattern) === claim
    ) {
      refusals.push(
        `Two exclusive rules claim ${JSON.stringify(claim)}; only one can be the rule for those paths.`,
      );
    }
  }

  return refusals;
}

/** Validates a whole write: the floor and every rule, as one setting. */
export async function validateApprovalRuleSet(
  input: { floor: number; rules: ApprovalRuleDraft[] },
  context: ApprovalValidationContext,
): Promise<string[]> {
  const refusals: string[] = [];
  if (!Number.isInteger(input.floor) || input.floor < 0 || input.floor > MAX_COUNT) {
    refusals.push(`The floor is between 0 and ${MAX_COUNT}.`);
  }
  const seen = new Set<string>();
  for (const draft of input.rules) {
    if (draft.mode === "floor") {
      refusals.push("The floor is set once as a count, not as a rule.");
      continue;
    }
    if (draft.id !== undefined) {
      if (seen.has(draft.id)) refusals.push(`Rule id ${JSON.stringify(draft.id)} appears twice.`);
      seen.add(draft.id);
    }
    refusals.push(
      ...(await validateApprovalRule(draft, { ...context, rules: input.rules })),
    );
  }
  return [...new Set(refusals)];
}

// ── storage ─────────────────────────────────────────────────────────────────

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
  dismissSatisfactions(
    scope: string,
    pullNumber: number,
    capacities: string[],
  ): Promise<number>;
  /**
   * Moves the surviving satisfactions onto a new head after a push that did not
   * touch their paths. Being a statement about the same pull, the approval still
   * holds; without this every push would look stale (0037).
   */
  carrySatisfactions(
    scope: string,
    pullNumber: number,
    headSha: string,
  ): Promise<number>;
}

interface RuleRow {
  id: string;
  scope: string;
  pattern: string;
  mode: ApprovalRuleMode;
  count: number;
  optional: number;
  label: string | null;
  created_at: number;
  updated_at: number;
}

interface ApproverRow {
  rule_id: string;
  kind: ApprovalApproverKind;
  subject: string;
}

interface SatisfactionRow {
  scope: string;
  pull_number: number;
  rule_id: string | null;
  approver: string;
  capacity: string;
  head_sha: string;
  satisfied_at: number;
}

function ruleId(value: string | undefined): string {
  if (value === undefined) return crypto.randomUUID();
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(value)) {
    throw new Error(`approval rule id is not safe: ${JSON.stringify(value)}`);
  }
  return value;
}

export function createApprovalRuleStore(options: {
  driver: SqlDriver;
  now?: () => number;
}): ApprovalRuleStore {
  const driver = options.driver;
  const now = options.now ?? (() => Math.floor(Date.now() / 1000));

  async function loadRules(scope: string): Promise<ApprovalRule[]> {
    const rows = await driver.query<RuleRow>(
      `SELECT id, scope, pattern, mode, "count" AS count, "optional" AS optional, label,
              created_at, updated_at
         FROM approval_rules
        WHERE scope = ?
        ORDER BY created_at ASC, id ASC`,
      [scope],
      "strong",
    );
    if (rows.length === 0) return [];

    const approvers = await driver.query<ApproverRow>(
      `SELECT rule_id, kind, subject
         FROM approval_rule_approvers
        WHERE scope = ?
        ORDER BY rule_id ASC, kind ASC, subject ASC`,
      [scope],
      "strong",
    );
    const byRule = new Map<string, ApprovalRuleApprover[]>();
    for (const approver of approvers) {
      const list = byRule.get(approver.rule_id) ?? [];
      list.push({ kind: approver.kind, subject: approver.subject });
      byRule.set(approver.rule_id, list);
    }

    return rows.map((row) => ({
      id: row.id,
      scope: row.scope,
      pattern: row.pattern,
      mode: row.mode,
      count: Number(row.count),
      optional: Number(row.optional) === 1,
      ...(row.label ? { label: row.label } : {}),
      approvers: byRule.get(row.id) ?? [],
      createdAt: Number(row.created_at),
      updatedAt: Number(row.updated_at),
    }));
  }

  async function replaceRules(
    scope: string,
    input: { floor: number; rules: ApprovalRuleDraft[] },
  ): Promise<ApprovalRule[]> {
    const at = now();
    const statements: SqlStatement[] = [
      {
        sql: "DELETE FROM approval_rule_approvers WHERE scope = ?",
        params: [scope],
      },
      { sql: "DELETE FROM approval_rules WHERE scope = ?", params: [scope] },
    ];

    if (input.floor > 0) {
      statements.push({
        sql: `INSERT INTO approval_rules
                (scope, id, pattern, mode, "count", "optional", label, created_at, updated_at)
              VALUES (?, ?, '', 'floor', ?, 0, NULL, ?, ?)`,
        params: [scope, "floor", input.floor, at, at],
      });
    }

    const ids = new Set<string>();
    for (const draft of input.rules) {
      if (draft.mode === "floor") continue;
      const id = ruleId(draft.id);
      if (ids.has(id) || id === "floor") {
        throw new Error(`approval rule id ${JSON.stringify(id)} is already in the set`);
      }
      ids.add(id);
      statements.push({
        sql: `INSERT INTO approval_rules
                (scope, id, pattern, mode, "count", "optional", label, created_at, updated_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        params: [
          scope,
          id,
          normalizePath(draft.pattern),
          draft.mode,
          Math.trunc(draft.count),
          draft.optional === true ? 1 : 0,
          draft.label ?? null,
          at,
          at,
        ],
      });
      for (const approver of cleanApprovers(draft.approvers)) {
        statements.push({
          sql: `INSERT INTO approval_rule_approvers (scope, rule_id, kind, subject)
                VALUES (?, ?, ?, ?)`,
          params: [scope, id, approver.kind, approver.subject],
        });
      }
    }

    await driver.batch(statements);
    return await loadRules(scope);
  }

  async function deleteRules(scope: string): Promise<void> {
    await driver.batch([
      { sql: "DELETE FROM approval_rule_approvers WHERE scope = ?", params: [scope] },
      { sql: "DELETE FROM approval_rules WHERE scope = ?", params: [scope] },
    ]);
  }

  async function listSatisfactions(
    scope: string,
    pullNumber: number,
  ): Promise<ApprovalSatisfaction[]> {
    const rows = await driver.query<SatisfactionRow>(
      `SELECT scope, pull_number, rule_id, approver, capacity, head_sha, satisfied_at
         FROM approval_satisfactions
        WHERE scope = ? AND pull_number = ?
        ORDER BY satisfied_at ASC, approver ASC`,
      [scope, pullNumber],
      "strong",
    );
    return rows.map((row) => ({
      scope: row.scope,
      pullNumber: Number(row.pull_number),
      ...(row.rule_id ? { ruleId: row.rule_id } : {}),
      approver: row.approver,
      capacity: row.capacity,
      headSha: row.head_sha,
      satisfiedAt: Number(row.satisfied_at),
    }));
  }

  async function putSatisfaction(satisfaction: ApprovalSatisfaction): Promise<void> {
    await driver.execute(
      `INSERT INTO approval_satisfactions
              (scope, pull_number, rule_id, approver, capacity, head_sha, satisfied_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(scope, pull_number, approver) DO UPDATE SET
         rule_id = excluded.rule_id,
         capacity = excluded.capacity,
         head_sha = excluded.head_sha,
         satisfied_at = excluded.satisfied_at`,
      [
        satisfaction.scope,
        satisfaction.pullNumber,
        satisfaction.ruleId ?? null,
        satisfaction.approver,
        satisfaction.capacity,
        satisfaction.headSha,
        satisfaction.satisfiedAt,
      ],
    );
  }

  async function deleteSatisfaction(
    scope: string,
    pullNumber: number,
    approver: string,
  ): Promise<void> {
    await driver.execute(
      "DELETE FROM approval_satisfactions WHERE scope = ? AND pull_number = ? AND approver = ?",
      [scope, pullNumber, approver],
    );
  }

  async function dismissSatisfactions(
    scope: string,
    pullNumber: number,
    capacities: string[],
  ): Promise<number> {
    if (capacities.length === 0) return 0;
    const placeholders = capacities.map(() => "?").join(", ");
    const params: SqlValue[] = [scope, pullNumber, ...capacities];
    const result = await driver.execute(
      `DELETE FROM approval_satisfactions
        WHERE scope = ? AND pull_number = ? AND capacity IN (${placeholders})`,
      params,
    );
    return result.changes;
  }

  async function carrySatisfactions(
    scope: string,
    pullNumber: number,
    headSha: string,
  ): Promise<number> {
    const result = await driver.execute(
      `UPDATE approval_satisfactions
          SET head_sha = ?
        WHERE scope = ? AND pull_number = ? AND head_sha <> ?`,
      [headSha, scope, pullNumber, headSha],
    );
    return result.changes;
  }

  return {
    loadRules,
    replaceRules,
    deleteRules,
    listSatisfactions,
    putSatisfaction,
    deleteSatisfaction,
    dismissSatisfactions,
    carrySatisfactions,
  };
}

/**
 * The store a caller's rules live in.
 *
 * An explicit `approvalRules` wins. Otherwise a SQL-backed store (the deployment)
 * gets one over the same rqlite endpoint; a JSONL store (tests) gets none, and the
 * legacy branch-protection evaluator answers there. That keeps every surface on
 * one evaluator per deployment instead of two stores that disagree.
 */
const derived = new WeakMap<object, ApprovalRuleStore>();
let derivedFromConfig: ApprovalRuleStore | undefined;

export interface ApprovalStoreHost {
  approvalRules?: ApprovalRuleStore;
  store?: unknown;
  now?: () => number;
}

export function approvalStoreFor(deps: ApprovalStoreHost): ApprovalRuleStore | undefined {
  if (deps.approvalRules) return deps.approvalRules;

  const store = deps.store as { leases?: unknown } | undefined;
  if (!store || typeof store !== "object" || !("leases" in store)) return undefined;

  const cached = derived.get(store);
  if (cached) return cached;
  derivedFromConfig ??= createApprovalRuleStore({
    driver: rqliteDriver({ url: config.storeUrl }),
    ...(deps.now ? { now: deps.now } : {}),
  });
  derived.set(store, derivedFromConfig);
  return derivedFromConfig;
}

// ── the pull-shaped helpers every surface shares ─────────────────────────────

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

export async function pullChangedPaths(
  deps: ApprovalDiffDeps,
  key: string,
  pull: ApprovalPull,
): Promise<{ paths: string[]; truncated: boolean }> {
  const bases = await deps.enroute.findMergeBases(key, pull.headSha, pull.baseSha);
  const base = bases.baseCommitIds[0] ?? pull.baseSha;
  const diff = await deps.enroute.diffCommit(key, pull.headSha, base);
  return { paths: diff.changes.map((change) => change.path), truncated: diff.truncated };
}

async function dismissStaleFor(
  deps: ApprovalDiffDeps,
  key: string,
  pull: ApprovalPull,
): Promise<boolean> {
  const protections = await deps.store.repo(key).protections.list();
  const refname = `refs/heads/${pull.baseRef}`;
  const rule = protections.find((candidate) =>
    candidate.pattern.endsWith("*")
      ? refname.startsWith(candidate.pattern.slice(0, -1))
      : candidate.pattern === refname,
  );
  return rule?.dismissStale ?? true;
}

/**
 * Resolves every team a rule set names once, so evaluation itself stays
 * synchronous and two requirements cannot see different rosters.
 */
export async function loadTeamLookup(
  store: Store,
  rules: ApprovalRule[],
): Promise<(id: string) => TeamRecord | undefined> {
  const ids = new Set<string>();
  for (const rule of rules) {
    for (const approver of rule.approvers) {
      if (approver.kind === "team") ids.add(approver.subject);
    }
  }
  const found = new Map<string, TeamRecord>();
  await Promise.all(
    [...ids].map(async (id) => {
      const record = await store.teams.get(id);
      if (record) found.set(id, record);
    }),
  );
  return (id) => found.get(id);
}

/**
 * The one evaluation the merge gate, GraphQL and the requirements endpoint use.
 * `undefined` means no approval-rule store is configured and the caller should
 * keep using the legacy branch-protection evaluation.
 */
export async function evaluatePullApprovals(
  deps: ApprovalDiffDeps,
  key: string,
  pull: ApprovalPull,
  viewer?: string,
): Promise<ApprovalEvaluation | undefined> {
  const store = approvalStoreFor(deps);
  if (!store) return undefined;

  const rules = await store.loadRules(key);
  const satisfactions = await store.listSatisfactions(key, pull.number);
  const dismissStale = await dismissStaleFor(deps, key, pull);
  const team = await loadTeamLookup(deps.store, rules);

  let changed: { paths: string[]; truncated: boolean } = { paths: [], truncated: true };
  try {
    changed = await pullChangedPaths(deps, key, pull);
  } catch {
    // The diff could not be read. "I cannot check" must not read as "nothing
    // changed": every path rule applies, which is the failing-closed answer.
    changed = { paths: [], truncated: true };
  }

  return evaluateApprovalRules({
    rules,
    changedPaths: changed.paths,
    truncated: changed.truncated,
    satisfactions,
    headSha: pull.headSha,
    dismissStale,
    team,
    ...(viewer !== undefined ? { viewer } : {}),
  });
}

/**
 * Targeted dismissal (0037): a push invalidates only the requirements whose
 * paths it changed. The floor is untouched — it counts whoever remains.
 */
export async function dismissOnPush(
  deps: ApprovalDiffDeps,
  key: string,
  pull: ApprovalPull,
  fromSha: string,
  toSha: string,
): Promise<number> {
  const store = approvalStoreFor(deps);
  if (!store) return 0;
  if (fromSha === toSha) return 0;
  if (!(await dismissStaleFor(deps, key, pull))) return 0;

  const rules = await store.loadRules(key);
  const diff = await deps.enroute.diffCommit(key, toSha, fromSha);
  const paths = diff.changes.map((change) => change.path);

  const capacities = rules
    .filter((rule) => rule.mode === "path" || rule.mode === "exclusive")
    .filter(
      (rule) => diff.truncated || paths.some((path) => patternMatches(rule.pattern, path)),
    )
    .map((rule) => capacityForRule(rule.id));

  const dismissed = await store.dismissSatisfactions(key, pull.number, capacities);
  // Whatever survived did not see the changed paths, so it holds for the new
  // head. Failing to carry would turn every push into a full reset.
  await store.carrySatisfactions(key, pull.number, toSha);
  return dismissed;
}

/**
 * The requirement a review should default to when the caller did not choose
 * one: the first unmet requirement the author of the review is eligible for,
 * then the floor, then any eligible requirement.
 */
export function chooseCapacity(
  evaluation: ApprovalEvaluation,
  login: string,
  team?: (id: string) => TeamRecord | undefined,
): RequirementState | undefined {
  const eligible = evaluation.requirements.filter((requirement) =>
    isEligibleFor(requirement, login, team),
  );
  return (
    eligible.find((requirement) => requirement.blocking && !requirement.satisfied) ??
    eligible.find((requirement) => !requirement.satisfied) ??
    eligible.find((requirement) => requirement.kind === "floor") ??
    eligible[0]
  );
}
