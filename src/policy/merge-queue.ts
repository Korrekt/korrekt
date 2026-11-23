/**
 * A serialized merge queue.
 *
 * Enqueueing is optimistic: the entry remembers the head it saw, and the worker rechecks
 * the pull request and the protection rules immediately before merging. A push that lands
 * while an entry waits fails that entry rather than merging something nobody reviewed.
 *
 * The worker is not the lock. Any replica may run a worker — the queue is store state, not
 * process state — so an entry is merged only by the replica that holds its lease (D7,
 * 0026). A replica that dies mid-merge stops renewing, the lease expires, and another
 * replica's sweep reclaims the entry instead of leaving it "merging" forever. Where the
 * store has no lease table (the JSONL store the hook-only tests use) the old
 * single-writer path is kept, and `start()` is the only crash recovery.
 */

import type { ApiDeps } from "../api/v3/helpers";
import { mergePullRequest } from "../api/v3/pulls";
import { leasesOf, leaseOwner, type LeaseQueue } from "../delivery/lease";
import type { Actor, MergeQueueRecord, PullRecord } from "../store/types";
import { log } from "../lib/logger";

export const MERGE_LEASE_KIND = "merge";

/**
 * Long enough for a merge that has to build a commit through Enroute, short enough that a
 * dead replica costs a minute rather than an afternoon. The holder renews while it works.
 */
export const MERGE_LEASE_SECONDS = 120;
const MERGE_LEASE_RENEW_MS = 40_000;
const DEFAULT_SWEEP_SECONDS = 30;

export interface MergeQueueService {
  enqueue(key: string, pull: PullRecord, actor: Actor): Promise<MergeQueueRecord>;
  remove(key: string, pullNumber: number): Promise<void>;
  list(key: string): Promise<MergeQueueRecord[]>;
  kick(key: string): void;
  /** Resume entries left queued by a previous process, and start the reclaim sweep. */
  start(): Promise<void>;
  stop(): void;
}

export class MergeQueueError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "MergeQueueError";
    this.status = status;
  }
}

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

export function createMergeQueue(input: {
  deps: ApiDeps;
  now?: () => number;
  /** How often to look for leases whose holder died. `0` disables the sweep (tests). */
  sweepSeconds?: number;
}): MergeQueueService {
  const deps = input.deps;
  const now = input.now ?? deps.now;
  const running = new Set<string>();
  const timers = new Set<ReturnType<typeof setTimeout>>();
  const leases = leasesOf(deps.store);
  let sweep: ReturnType<typeof setInterval> | undefined;

  async function update(
    key: string,
    number: number,
    change: (record: MergeQueueRecord) => MergeQueueRecord,
  ): Promise<MergeQueueRecord | undefined> {
    const scope = deps.store.repo(key);
    const current = await scope.mergeQueue.get(String(number));
    if (!current) return undefined;
    const next = { ...change(current), version: current.version + 1, updatedAt: now() };
    try {
      return await scope.mergeQueue.put(next, current.version);
    } catch {
      return await scope.mergeQueue.get(String(number));
    }
  }

  async function fail(key: string, record: MergeQueueRecord, message: string): Promise<void> {
    await update(key, record.pullNumber, (current) => ({
      ...current,
      state: "failed",
      error: message,
    }));
  }

  /** Runs one entry. The caller owns its lease; this records the outcome. */
  async function merge(
    key: string,
    entry: MergeQueueRecord,
    lease: MergeLeaseHandle | undefined,
  ): Promise<void> {
    const scope = deps.store.repo(key);

    const merging = await update(key, entry.pullNumber, (current) => ({
      ...current,
      state: "merging",
      error: undefined,
    }));
    if (!merging || merging.state !== "merging") return;

    const pull = await scope.pulls.get(String(entry.pullNumber));
    if (!pull) {
      await fail(key, entry, "Pull request not found");
      return;
    }

    // A reclaimed entry may describe a merge that already landed: the previous holder
    // updated the ref and died before it updated this row. Recording that outcome is the
    // only safe answer; merging again would be a second merge of the same pull request.
    if (pull.state !== "open") {
      if (pull.state === "merged") {
        await update(key, entry.pullNumber, (current) => ({
          ...current,
          state: "merged",
          mergeCommit: pull.mergeCommit,
          error: undefined,
        }));
      } else {
        await fail(key, entry, "The pull request was closed while it waited");
      }
      return;
    }
    if (pull.headSha !== entry.headSha) {
      await fail(key, entry, "The head branch changed while queued; enqueue it again");
      return;
    }

    const renewing = lease
      ? setInterval(() => {
          void lease.renew().then((held) => {
            if (!held)
              log.warn("merge lease expired while the merge was running", {
                repo: key,
                pull: entry.pullNumber,
              });
          });
        }, MERGE_LEASE_RENEW_MS)
      : undefined;
    renewing?.unref?.();

    try {
      const outcome = await mergePullRequest(deps, key, pull, entry.enqueuedBy, {
        expectedHeadSha: entry.headSha,
        fromQueue: true,
      });
      if (outcome.ok) {
        await update(key, entry.pullNumber, (current) => ({
          ...current,
          state: "merged",
          mergeCommit: outcome.commitId,
          error: undefined,
        }));
      } else {
        await fail(key, entry, outcome.message);
      }
    } catch (error) {
      log.error("merge queue entry failed", { repo: key, pull: entry.pullNumber, error });
      await fail(key, entry, error instanceof Error ? error.message : "The merge failed");
    } finally {
      if (renewing) clearInterval(renewing);
    }
  }

  async function processRepo(key: string): Promise<void> {
    if (running.has(key)) return;
    running.add(key);
    try {
      for (;;) {
        const entries = (await deps.store.repo(key).mergeQueue.list())
          // "merging" only matters when the holder's lease may have expired; whether it
          // has is the claim's decision, not this filter's.
          .filter(
            (entry) =>
              entry.state === "queued" || (leases !== undefined && entry.state === "merging"),
          )
          .sort((left, right) => left.enqueuedAt - right.enqueuedAt);
        const first = entries[0];
        if (!first) return;

        if (!leases) {
          await merge(key, first, undefined);
          continue;
        }

        let claimed: { entry: MergeQueueRecord; lease: MergeLeaseHandle } | undefined;
        for (const candidate of entries) {
          const lease = await acquireMergeLease({
            leases,
            key,
            pullNumber: candidate.pullNumber,
            owner: leaseOwner("merge"),
            now,
          });
          if (lease) {
            claimed = { entry: candidate, lease };
            break;
          }
        }
        // Every pending entry is held by a live replica. Nothing to do until its lease
        // expires and the sweep runs again.
        if (!claimed) return;

        try {
          await merge(key, claimed.entry, claimed.lease);
          await claimed.lease.release("done");
        } catch (error) {
          await claimed.lease.release("failed");
          throw error;
        }
      }
    } finally {
      running.delete(key);
    }
  }

  function schedule(key: string): void {
    if (running.has(key)) return;
    const timer = setTimeout(() => {
      timers.delete(timer);
      void processRepo(key).catch((error) => {
        log.error("merge queue processing failed", { repo: key, error });
      });
    }, 0);
    timers.add(timer);
  }

  /**
   * Repositories that may have been abandoned mid-merge. An expired lease is exactly the
   * trace a dead replica leaves; nothing else in the store says "this entry was being
   * merged when its process stopped". A released row has no expiry at all, which is what
   * keeps settled repositories out of every sweep.
   */
  async function sweepExpired(): Promise<void> {
    if (!leases) return;
    const at = now();
    const pending = await leases.list({ kind: MERGE_LEASE_KIND });
    const scopes = new Set(
      pending
        .filter((row) => row.leaseExpiresAt !== null && row.leaseExpiresAt <= at)
        .map((row) => row.scope),
    );
    for (const scope of scopes) schedule(scope);
  }

  return {
    async enqueue(key, pull, actor) {
      const scope = deps.store.repo(key);
      const current = await scope.pulls.get(String(pull.number));
      if (!current) throw new MergeQueueError(404, "Not Found");
      if (current.state !== "open") {
        throw new MergeQueueError(405, "Only an open pull request can be queued");
      }
      const existing = await scope.mergeQueue.get(String(pull.number));
      if (existing?.state === "merging") {
        throw new MergeQueueError(409, "That pull request is already being merged");
      }

      const at = now();
      const record: MergeQueueRecord = {
        id: String(pull.number),
        version: (existing?.version ?? 0) + 1,
        pullNumber: pull.number,
        headSha: current.headSha,
        baseRef: current.baseRef,
        enqueuedBy: actor,
        enqueuedAt: at,
        state: "queued",
        updatedAt: at,
      };
      await scope.mergeQueue.put(record, existing?.version ?? 0);
      schedule(key);
      return record;
    },

    async remove(key, pullNumber) {
      const scope = deps.store.repo(key);
      const existing = await scope.mergeQueue.get(String(pullNumber));
      if (!existing) throw new MergeQueueError(404, "Not Found");
      if (existing.state === "merging") {
        throw new MergeQueueError(409, "That pull request is already being merged");
      }
      await scope.mergeQueue.delete(existing.id, existing.version);
    },

    async list(key) {
      return (await deps.store.repo(key).mergeQueue.list()).sort(
        (left, right) => left.enqueuedAt - right.enqueuedAt,
      );
    },

    kick(key) {
      schedule(key);
    },

    async start() {
      for (const meta of await deps.store.repositories.list()) {
        const scope = deps.store.repo(meta.key);
        const entries = await scope.mergeQueue.list();
        if (!leases) {
          // Single-writer recovery: nothing else will move a "merging" row.
          for (const entry of entries) {
            if (entry.state === "merging") {
              await update(meta.key, entry.pullNumber, (current) => ({
                ...current,
                state: "queued",
                error: "Resumed after a restart",
              }));
            }
          }
        }
        if ((await scope.mergeQueue.list()).some((entry) => pendingWork(entry, leases))) {
          schedule(meta.key);
        }
      }

      const interval = input.sweepSeconds ?? DEFAULT_SWEEP_SECONDS;
      if (leases && interval > 0 && !sweep) {
        sweep = setInterval(() => {
          void sweepExpired().catch((error: unknown) => {
            log.warn("merge queue sweep failed", { error });
          });
        }, interval * 1000);
        sweep.unref?.();
      }
    },

    stop() {
      for (const timer of timers) clearTimeout(timer);
      timers.clear();
      if (sweep) clearInterval(sweep);
      sweep = undefined;
    },
  };
}

function pendingWork(entry: MergeQueueRecord, leases: LeaseQueue | undefined): boolean {
  return entry.state === "queued" || (leases !== undefined && entry.state === "merging");
}
