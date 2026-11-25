/** Work claimed under a lease, so any replica may do it (0007, 0025, 0040, 0026). */

/** One queued unit of work claimed under a lease (0007, 0025, 0040). */
export interface LeaseEntry {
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

export interface LeaseEnqueueInput {
  kind: string;
  scope?: string;
  /** Opaque to the store: a delivery keeps its own job JSON here. */
  payload: string;
  /** Defaults to `queued`. */
  state?: string;
  dedupeKey?: string;
  id?: string;
  now?: number;
}

export interface LeaseClaimOptions {
  kind: string;
  owner: string;
  now?: number;
  ttlSeconds?: number;
  /** Only rows in this state are claimed. Defaults to `queued`. */
  state?: string;
  scope?: string;
}

export interface ClaimByIdOptions {
  owner: string;
  now?: number;
  ttlSeconds?: number;
  /** When given, the row is only claimed while it is in this state. */
  state?: string;
}

/**
 * The lease API the queues need, named structurally so a JSONL-only test store can leave
 * it out and a SQL store satisfies it without either importing the other.
 *
 * Claiming is a conditional UPDATE on the store side, not read-then-write: two replicas
 * that race for a row both run it and exactly one wins (0026).
 */
export interface LeaseQueue {
  enqueue(input: LeaseEnqueueInput): Promise<LeaseEntry>;
  claim(options: LeaseClaimOptions): Promise<LeaseEntry | undefined>;
  /**
   * Claims one named row, for work whose identity is the row (a merge-queue entry) rather
   * than "the next thing in the queue". Same conditional UPDATE as `claim`.
   */
  claimById(id: string, options: ClaimByIdOptions): Promise<LeaseEntry | undefined>;
  renew(
    id: string,
    owner: string,
    options?: { now?: number; ttlSeconds?: number },
  ): Promise<boolean>;
  release(id: string, owner: string, options?: { state?: string; now?: number }): Promise<boolean>;
  reap(options?: { now?: number; kind?: string; state?: string }): Promise<number>;
  list(filter?: { kind?: string; scope?: string; state?: string }): Promise<LeaseEntry[]>;
  get(id: string): Promise<LeaseEntry | undefined>;
}
