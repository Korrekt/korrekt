/**
 * A serialized, in-process merge queue.
 *
 * Enqueueing is optimistic: the entry remembers the head it saw, and the
 * worker rechecks the pull request and the protection rules immediately before
 * merging. A push that lands while an entry waits fails that entry rather than
 * merging something nobody reviewed.
 *
 * One writer process (D12) means no cross-process lock is needed: the queue is
 * synchronous state in the store and the worker is a single loop.
 */

import type { ApiDeps } from "../api/v3/helpers";
import { mergePullRequest } from "../api/v3/pulls";
import type { Actor, MergeQueueRecord, PullRecord } from "../store/types";
import { log } from "../lib/logger";

export interface MergeQueueService {
  enqueue(key: string, pull: PullRecord, actor: Actor): Promise<MergeQueueRecord>;
  remove(key: string, pullNumber: number): Promise<void>;
  list(key: string): Promise<MergeQueueRecord[]>;
  kick(key: string): void;
  /** Resume entries left queued by a previous process. */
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

export function createMergeQueue(input: {
  deps: ApiDeps;
  now?: () => number;
}): MergeQueueService {
  const deps = input.deps;
  const now = input.now ?? deps.now;
  const running = new Set<string>();
  const timers = new Set<ReturnType<typeof setTimeout>>();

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

  async function processRepo(key: string): Promise<void> {
    if (running.has(key)) return;
    running.add(key);
    try {
      for (;;) {
        const scope = deps.store.repo(key);
        const entry = (await scope.mergeQueue.list())
          .filter((candidate) => candidate.state === "queued")
          .sort((left, right) => left.enqueuedAt - right.enqueuedAt)[0];
        if (!entry) return;

        const merging = await update(key, entry.pullNumber, (current) => ({
          ...current,
          state: "merging",
          error: undefined,
        }));
        if (!merging || merging.state !== "merging") continue;

        const pull = await scope.pulls.get(String(entry.pullNumber));
        if (!pull) {
          await fail(key, entry, "Pull request not found");
          continue;
        }
        if (pull.headSha !== entry.headSha) {
          await fail(key, entry, "The head branch changed while queued; enqueue it again");
          continue;
        }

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
          await fail(
            key,
            entry,
            error instanceof Error ? error.message : "The merge failed",
          );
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
        for (const entry of await scope.mergeQueue.list()) {
          if (entry.state === "merging") {
            await update(meta.key, entry.pullNumber, (current) => ({
              ...current,
              state: "queued",
              error: "Resumed after a restart",
            }));
          }
        }
        if ((await scope.mergeQueue.list()).some((entry) => entry.state === "queued")) {
          schedule(meta.key);
        }
      }
    },

    stop() {
      for (const timer of timers) clearTimeout(timer);
      timers.clear();
    },
  };
}
