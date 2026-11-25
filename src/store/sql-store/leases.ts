import type { SqlDriver, SqlValue } from "../sql";
import type { ClaimByIdOptions } from "../types";

export interface LeaseInput {
  kind: string;
  scope?: string;
  /** Opaque to the store: the merge queue keeps its entry JSON here. */
  payload: string;
  /** Defaults to `queued`. */
  state?: string;
  dedupeKey?: string;
  id?: string;
  now?: number;
}

export interface ClaimOptions {
  kind: string;
  owner: string;
  now?: number;
  ttlSeconds?: number;
  /** Only rows in this state are claimed. Defaults to `queued`. */
  state?: string;
  scope?: string;
}

export interface LeaseRow {
  id: string;
  kind: string;
  scope: string;
  payload: string;
  state: string;
  leaseOwner: string | null;
  leaseExpiresAt: number | null;
  attempts: number;
  dedupeKey: string | null;
  createdAt: number;
  updatedAt: number;
}

const LEASE_COLUMNS = `id, kind, scope, payload, state,
  lease_owner AS leaseOwner, lease_expires_at AS leaseExpiresAt,
  attempts, dedupe_key AS dedupeKey, created_at AS createdAt, updated_at AS updatedAt`;

/**
 * One row of work claimed under a lease (0026).
 *
 * Claiming is a conditional UPDATE, not a read followed by a write: two replicas that
 * race for the same row both run it, and exactly one sees `changes = 1`.
 */
export class LeaseTable {
  readonly #driver: SqlDriver;
  readonly #now: () => number;

  constructor(driver: SqlDriver, now: () => number) {
    this.#driver = driver;
    this.#now = now;
  }

  async #get(id: string): Promise<LeaseRow | undefined> {
    const rows = await this.#driver.query<LeaseRow>(
      `SELECT ${LEASE_COLUMNS} FROM leases WHERE id = ?`,
      [id],
    );
    return rows[0];
  }

  get(id: string): Promise<LeaseRow | undefined> {
    return this.#get(id);
  }

  async list(filter: { kind?: string; scope?: string; state?: string } = {}): Promise<LeaseRow[]> {
    const where: string[] = [];
    const params: SqlValue[] = [];
    if (filter.kind !== undefined) {
      where.push("kind = ?");
      params.push(filter.kind);
    }
    if (filter.scope !== undefined) {
      where.push("scope = ?");
      params.push(filter.scope);
    }
    if (filter.state !== undefined) {
      where.push("state = ?");
      params.push(filter.state);
    }
    const clause = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";
    return this.#driver.query<LeaseRow>(
      `SELECT ${LEASE_COLUMNS} FROM leases ${clause} ORDER BY created_at ASC, id ASC`,
      params,
      "weak",
    );
  }

  /**
   * Adds a row. `dedupeKey` makes an enqueue idempotent for the same (kind, scope), which
   * is what stops a retried trigger from queueing the same merge twice.
   */
  async enqueue(input: LeaseInput): Promise<LeaseRow> {
    const now = input.now ?? this.#now();
    const scope = input.scope ?? "";
    if (input.dedupeKey) {
      const existing = await this.#driver.query<LeaseRow>(
        `SELECT ${LEASE_COLUMNS} FROM leases
          WHERE kind = ? AND scope = ? AND dedupe_key = ? LIMIT 1`,
        [input.kind, scope, input.dedupeKey],
      );
      if (existing[0]) return existing[0];
    }

    const id = input.id ?? `lease_${crypto.randomUUID()}`;
    await this.#driver.execute(
      `INSERT INTO leases
         (id, kind, scope, payload, state, lease_owner, lease_expires_at,
          attempts, dedupe_key, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, NULL, NULL, 0, ?, ?, ?)`,
      [
        id,
        input.kind,
        scope,
        input.payload,
        input.state ?? "queued",
        input.dedupeKey ?? null,
        now,
        now,
      ],
    );
    const row = await this.#get(id);
    if (!row) throw new Error(`lease ${id} vanished after insert`);
    return row;
  }

  /**
   * Claims one claimable row. The candidate list is advisory; the UPDATE's guard is what
   * decides, so a lost race falls through to the next candidate instead of double-claiming.
   */
  async claim(options: ClaimOptions): Promise<LeaseRow | undefined> {
    // An owner is what makes a lease exclusive. Without one the guard updates no row and
    // the caller sees "nothing to do", which reads like an empty queue rather than a bug.
    if (!options.owner) throw new Error("a lease claim needs an owner");
    const now = options.now ?? this.#now();
    const ttl = options.ttlSeconds ?? 60;
    const expiresAt = now + ttl;
    const state = options.state ?? "queued";

    const where = [
      "kind = ?",
      "state = ?",
      "(lease_owner IS NULL OR lease_expires_at IS NULL OR lease_expires_at <= ?)",
    ];
    const params: SqlValue[] = [options.kind, state, now];
    if (options.scope !== undefined) {
      where.push("scope = ?");
      params.push(options.scope);
    }

    const candidates = await this.#driver.query<{ id: string }>(
      `SELECT id FROM leases WHERE ${where.join(" AND ")}
        ORDER BY created_at ASC, id ASC LIMIT 25`,
      params,
      "strong",
    );

    for (const candidate of candidates) {
      const result = await this.#driver.execute(
        `UPDATE leases
            SET lease_owner = ?, lease_expires_at = ?, attempts = attempts + 1, updated_at = ?
          WHERE id = ? AND kind = ? AND state = ?
            AND (lease_owner IS NULL OR lease_expires_at IS NULL OR lease_expires_at <= ?)`,
        [options.owner, expiresAt, now, candidate.id, options.kind, state, now],
      );
      if (result.changes === 1) return this.#get(candidate.id);
    }
    return undefined;
  }

  /**
   * Claims one named row. The merge queue names its lease after the entry it guards, so
   * "the next claimable row" is the wrong question: a replica must be able to ask whether
   * *this* entry is free without racing another entry into its place.
   */
  async claimById(id: string, options: ClaimByIdOptions): Promise<LeaseRow | undefined> {
    if (!options.owner) throw new Error("a lease claim needs an owner");
    const now = options.now ?? this.#now();
    const expiresAt = now + (options.ttlSeconds ?? 60);
    const stateClause = options.state === undefined ? "" : " AND state = ?";
    const params: SqlValue[] = [options.owner, expiresAt, now, id, now];
    if (options.state !== undefined) params.push(options.state);

    const result = await this.#driver.execute(
      `UPDATE leases
          SET lease_owner = ?, lease_expires_at = ?, attempts = attempts + 1, updated_at = ?
        WHERE id = ? AND (lease_owner IS NULL OR lease_expires_at IS NULL OR lease_expires_at <= ?)${stateClause}`,
      params,
    );
    if (result.changes !== 1) return undefined;
    return this.#get(id);
  }

  /** Extends a lease the caller still owns. An expired lease cannot be renewed. */
  async renew(
    id: string,
    owner: string,
    options: { now?: number; ttlSeconds?: number } = {},
  ): Promise<boolean> {
    const now = options.now ?? this.#now();
    const result = await this.#driver.execute(
      `UPDATE leases SET lease_expires_at = ?, updated_at = ?
        WHERE id = ? AND lease_owner = ?
          AND (lease_expires_at IS NULL OR lease_expires_at > ?)`,
      [now + (options.ttlSeconds ?? 60), now, id, owner, now],
    );
    return result.changes === 1;
  }

  /** Gives the row back, optionally moving it to a new state. */
  async release(
    id: string,
    owner: string,
    options: { state?: string; now?: number } = {},
  ): Promise<boolean> {
    const now = options.now ?? this.#now();
    const result = await this.#driver.execute(
      `UPDATE leases
          SET lease_owner = NULL, lease_expires_at = NULL, state = COALESCE(?, state), updated_at = ?
        WHERE id = ? AND lease_owner = ?`,
      [options.state ?? null, now, id, owner],
    );
    return result.changes === 1;
  }

  /** Clears leases whose owner is gone, so any replica may claim the work again. */
  async reap(options: { now?: number; kind?: string; state?: string } = {}): Promise<number> {
    const now = options.now ?? this.#now();
    const where = [
      "lease_owner IS NOT NULL",
      "lease_expires_at IS NOT NULL",
      "lease_expires_at <= ?",
    ];
    const conditions: SqlValue[] = [now];
    if (options.kind !== undefined) {
      where.push("kind = ?");
      conditions.push(options.kind);
    }
    if (options.state !== undefined) {
      where.push("state = ?");
      conditions.push(options.state);
    }
    const result = await this.#driver.execute(
      `UPDATE leases SET lease_owner = NULL, lease_expires_at = NULL, updated_at = ?
        WHERE ${where.join(" AND ")}`,
      [now, ...conditions],
    );
    return result.changes;
  }
}
