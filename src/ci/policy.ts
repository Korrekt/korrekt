/**
 * The per-repository CI push policy (0046).
 *
 * A capability may push, but "may push" is not "may push anywhere". The policy is the
 * place a project says "jobs on `main` may publish `pages`; jobs elsewhere may not", and it
 * is consulted by `pre_receive` — so a CI push still meets branch protection first and the
 * policy second. There is no path around either.
 *
 * A repository with no policy is deny-all. That is the only safe default: an empty policy
 * that allowed pushes would make "CI is not configured" indistinguishable from "CI may
 * write anywhere", and the second is exactly what a leaked build credential wants.
 *
 * Storage is the `ci_push_policy` table from migration 0004. The rule list is one small
 * document read as a whole on a push, which is why it is not a second table to join.
 */

import { ConflictError } from "../store/jsonl";
import type { SqlDriver } from "../store/sql";
import type { JobCapabilityClaim } from "../enroute/hooks/token";
import type { RefCommand } from "../enroute/hooks/codec";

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

export interface CiPolicyRecord {
  repo: string;
  version: number;
  policy: CiPushPolicy;
  updatedAt: number;
}

/**
 * The `ci_push_policy` rows.
 *
 * Reads are strong: the answer decides whether a push lands, and a follower's lag must not
 * admit one the leader has already revoked. Writes are a compare-and-set so two
 * administrators editing at once cannot silently overwrite each other.
 */
export class CiPushPolicyStore {
  readonly #driver: SqlDriver;
  readonly #now: () => number;

  constructor(driver: SqlDriver, now: () => number) {
    this.#driver = driver;
    this.#now = now;
  }

  async record(repo: string): Promise<CiPolicyRecord | undefined> {
    const rows = await this.#driver.query<{
      repo: string;
      version: number;
      doc: string;
      updated_at: number;
    }>(
      "SELECT repo, version, doc, updated_at FROM ci_push_policy WHERE repo = ?",
      [repo],
      "strong",
    );
    const row = rows[0];
    if (!row) return undefined;

    let parsed: unknown;
    try {
      parsed = JSON.parse(row.doc);
    } catch {
      // A row this version cannot read refuses every CI push for the repository rather
      // than falling back to a default that might allow one.
      return undefined;
    }
    const policy = parseCiPushPolicy(parsed);
    if (!policy) return undefined;

    return {
      repo: row.repo,
      version: Number(row.version),
      policy,
      updatedAt: Number(row.updated_at),
    };
  }

  async get(repo: string): Promise<CiPushPolicy | undefined> {
    return (await this.record(repo))?.policy;
  }

  /**
   * Writes a policy. `expectedVersion` is the version the caller read — `0` for "there was
   * none" — and a mismatch is a conflict rather than a lost update.
   */
  async put(repo: string, policy: CiPushPolicy, expectedVersion = 0): Promise<CiPolicyRecord> {
    const valid = parseCiPushPolicy(policy);
    if (!valid) throw new Error("refusing to store an unvalidated CI push policy");

    const now = this.#now();
    const current = await this.record(repo);
    const version = current?.version ?? 0;

    if (version !== expectedVersion) {
      throw new ConflictError(
        `the CI push policy for ${repo} is at ${version}, expected ${expectedVersion}`,
      );
    }

    if (!current) {
      try {
        await this.#driver.execute(
          "INSERT INTO ci_push_policy (repo, version, doc, updated_at) VALUES (?, 1, ?, ?)",
          [repo, JSON.stringify(valid), now],
        );
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (/UNIQUE constraint failed/i.test(message)) {
          throw new ConflictError(`the CI push policy for ${repo} already exists`);
        }
        throw error;
      }
      return { repo, version: 1, policy: valid, updatedAt: now };
    }

    const next = version + 1;
    const result = await this.#driver.execute(
      `UPDATE ci_push_policy SET version = ?, doc = ?, updated_at = ?
        WHERE repo = ? AND version = ?`,
      [next, JSON.stringify(valid), now, repo, version],
    );
    if (result.changes !== 1) {
      throw new ConflictError(`the CI push policy for ${repo} changed while it was being written`);
    }
    return { repo, version: next, policy: valid, updatedAt: now };
  }

  /** Removing the policy returns the repository to deny-all, not to allow-all. */
  async delete(repo: string, expectedVersion?: number): Promise<void> {
    if (expectedVersion === undefined) {
      await this.#driver.execute("DELETE FROM ci_push_policy WHERE repo = ?", [repo]);
      return;
    }
    const result = await this.#driver.execute(
      "DELETE FROM ci_push_policy WHERE repo = ? AND version = ?",
      [repo, expectedVersion],
    );
    if (result.changes !== 1) {
      throw new ConflictError(
        `the CI push policy for ${repo} is not at version ${expectedVersion}`,
      );
    }
  }
}

export function createCiPolicyStore(options: {
  driver: SqlDriver;
  now?: () => number;
}): CiPushPolicyStore {
  return new CiPushPolicyStore(
    options.driver,
    options.now ?? (() => Math.floor(Date.now() / 1000)),
  );
}
