/**
 * The shared shape of the two leased queues (0025 webhooks, 0040 mail).
 *
 * A queue row is a `leases` row. Claiming increments `attempts`, so a replica that dies
 * mid-attempt has still spent that attempt; that is deliberate, because the alternative —
 * refunding an attempt on a crash — is a queue that can retry a poison job forever.
 */

import { hostname } from "node:os";

import type { LeaseEntry, LeaseQueue } from "../store/types";

export type { LeaseEntry, LeaseQueue };

export const DEFAULT_MAX_ATTEMPTS = 6;
export const DEFAULT_BASE_DELAY_SECONDS = 30;
export const DEFAULT_MAX_DELAY_SECONDS = 3600;
export const DEFAULT_LEASE_SECONDS = 60;

/**
 * Exponential backoff, measured from the attempt that just failed.
 *
 * Deterministic rather than jittered: a delivery's retry schedule is inspectable, and the
 * per-replica spread jitter buys is small next to the fact that every replica reads the
 * same row and only one can claim it. The cap is an hour because a receiver that is down
 * for longer than that is a receiver an operator should be told about, not one a queue
 * should keep hammering.
 */
export function backoffSeconds(
  attempts: number,
  baseSeconds = DEFAULT_BASE_DELAY_SECONDS,
  maxSeconds = DEFAULT_MAX_DELAY_SECONDS,
): number {
  const exponent = Math.max(attempts - 1, 0);
  return Math.min(baseSeconds * 2 ** exponent, maxSeconds);
}

/**
 * Who holds a lease. `hostname`/pid is enough to read a stuck row in an operator's log;
 * the random suffix stops two processes that reuse a pid after a restart from being
 * mistaken for one another within a lease window.
 */
export function leaseOwner(label = "korrekt"): string {
  return `${label}:${hostname()}:${process.pid}:${crypto.randomUUID().slice(0, 8)}`;
}

/** The lease a store exposes, if it has one. The JSONL test store does not. */
export function leasesOf(store: unknown): LeaseQueue | undefined {
  const candidate = (store as { leases?: unknown }).leases;
  if (!candidate || typeof candidate !== "object") return undefined;
  const queue = candidate as Partial<LeaseQueue>;
  return typeof queue.enqueue === "function" && typeof queue.claim === "function"
    ? (queue as LeaseQueue)
    : undefined;
}
