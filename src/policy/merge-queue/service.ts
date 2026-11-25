/**
 * The merge queue's worker and its sweeps (0026, D7).
 *
 * The worker is not the lock. Any replica may run a worker — the queue is store state, not
 * process state — so an entry is merged only by the replica that holds its lease. A
 * replica that dies mid-merge stops renewing, the lease expires, and another replica's
 * sweep reclaims the entry instead of leaving it "merging" forever. Where the store has no
 * lease table (the JSONL store the hook-only tests use) the old single-writer path is kept,
 * and `start()` is the only crash recovery.
 */

import type { ApiDeps } from "../../api/v3/helpers";
import { leasesOf, leaseOwner, type LeaseQueue } from "../../delivery/lease";
import { log } from "../../lib/logger";
import type { MergeQueueRecord } from "../../store/types";
import { mergeEntry, updateEntry, type MergeQueueContext } from "./entry";
import { MERGE_LEASE_KIND, acquireMergeLease, type MergeLeaseHandle } from "./lease";
import { MergeQueueError, type MergeQueueService } from "./types";

const DEFAULT_SWEEP_SECONDS = 30;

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
  const context: MergeQueueContext = { deps, now };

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
          await mergeEntry(context, key, first, undefined);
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
          await mergeEntry(context, key, claimed.entry, claimed.lease);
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
              await updateEntry(context, meta.key, entry.pullNumber, (current) => ({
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
