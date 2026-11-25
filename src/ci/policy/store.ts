/** The `ci_push_policy` rows (0046): the document a push is judged against. */

import type { SqlDriver } from "../../store/sql";
import { ConflictError } from "../../store/jsonl";
import { parseCiPushPolicy, type CiPushPolicy } from "./shared";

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
