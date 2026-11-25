/**
 * The lease that lets exactly one replica merge one entry (D7, 0026). A row that expires is
 * a promise nobody kept: the sweep reclaims it rather than leaving the entry "merging".
 */

import type { LeaseQueue } from "../../delivery/lease";

export const MERGE_LEASE_KIND = "merge";

/**
 * Long enough for a merge that has to build a commit through Enroute, short enough that a
 * dead replica costs a minute rather than an afternoon. The holder renews while it works.
 */
export const MERGE_LEASE_SECONDS = 120;

export interface MergeLeaseHandle {
  id: string;
  attempts: number;
  /** Keeps the lease alive while a merge runs. False means another replica may take it. */
  renew(): Promise<boolean>;
  release(state: "done" | "failed"): Promise<boolean>;
}

/**
 * The one lease row that guards a merge-queue entry.
 *
 * The row id is derived from (repository, pull number) rather than generated, so two
 * replicas that enqueue at the same instant insert the same primary key: one wins the
 * insert, the other reads the row that won. The `dedupe_key` lookup in `enqueue` is the
 * ordinary path; the deterministic id is what makes the race safe on a store that has no
 * unique index on `dedupe_key`.
 */
function mergeLeaseId(key: string, pullNumber: number): string {
  const digest = new Bun.CryptoHasher("sha256").update(`${key}#${pullNumber}`).digest("hex");
  return `merge_${digest.slice(0, 32)}`;
}

export async function acquireMergeLease(input: {
  leases: LeaseQueue;
  key: string;
  pullNumber: number;
  owner: string;
  now: () => number;
  ttlSeconds?: number;
}): Promise<MergeLeaseHandle | undefined> {
  const { leases, key, pullNumber, owner, now } = input;
  const ttlSeconds = input.ttlSeconds ?? MERGE_LEASE_SECONDS;
  const id = mergeLeaseId(key, pullNumber);

  try {
    await leases.enqueue({
      id,
      kind: MERGE_LEASE_KIND,
      scope: key,
      payload: JSON.stringify({ key, pullNumber }),
      dedupeKey: `${key}#${pullNumber}`,
      now: now(),
    });
  } catch (error) {
    // The other replica inserted first; the row it wrote is the one to claim.
    if (!(await leases.get(id))) throw error;
  }

  const claimed = await leases.claimById(id, { owner, now: now(), ttlSeconds });
  if (!claimed) return undefined;

  return {
    id: claimed.id,
    attempts: claimed.attempts,
    renew: () => leases.renew(claimed.id, owner, { now: now(), ttlSeconds }),
    release: (state) => leases.release(claimed.id, owner, { state, now: now() }),
  };
}
