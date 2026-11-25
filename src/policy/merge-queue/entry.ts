/** Running one entry: the state it moves through, and the merge it performs (0026). */

import type { ApiDeps } from "../../api/v3/helpers";
import { mergePullRequest } from "../../api/v3/pulls";
import { log } from "../../lib/logger";
import type { MergeQueueRecord } from "../../store/types";
import type { MergeLeaseHandle } from "./lease";

/** What the entry passes need: the routes' dependencies and the injected clock. */
export interface MergeQueueContext {
  deps: ApiDeps;
  now: () => number;
}

/** How often the holder renews while a merge runs; the lease itself lasts two of these. */
const MERGE_LEASE_RENEW_MS = 40_000;

export async function updateEntry(
  context: MergeQueueContext,
  key: string,
  number: number,
  change: (record: MergeQueueRecord) => MergeQueueRecord,
): Promise<MergeQueueRecord | undefined> {
  const { deps, now } = context;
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

async function failEntry(
  context: MergeQueueContext,
  key: string,
  record: MergeQueueRecord,
  message: string,
): Promise<void> {
  await updateEntry(context, key, record.pullNumber, (current) => ({
    ...current,
    state: "failed",
    error: message,
  }));
}

/** Runs one entry. The caller owns its lease; this records the outcome. */
export async function mergeEntry(
  context: MergeQueueContext,
  key: string,
  entry: MergeQueueRecord,
  lease: MergeLeaseHandle | undefined,
): Promise<void> {
  const { deps } = context;
  const scope = deps.store.repo(key);

  const merging = await updateEntry(context, key, entry.pullNumber, (current) => ({
    ...current,
    state: "merging",
    error: undefined,
  }));
  if (!merging || merging.state !== "merging") return;

  const pull = await scope.pulls.get(String(entry.pullNumber));
  if (!pull) {
    await failEntry(context, key, entry, "Pull request not found");
    return;
  }

  // A reclaimed entry may describe a merge that already landed: the previous holder
  // updated the ref and died before it updated this row. Recording that outcome is the
  // only safe answer; merging again would be a second merge of the same pull request.
  if (pull.state !== "open") {
    if (pull.state === "merged") {
      await updateEntry(context, key, entry.pullNumber, (current) => ({
        ...current,
        state: "merged",
        mergeCommit: pull.mergeCommit,
        error: undefined,
      }));
    } else {
      await failEntry(context, key, entry, "The pull request was closed while it waited");
    }
    return;
  }
  if (pull.headSha !== entry.headSha) {
    await failEntry(context, key, entry, "The head branch changed while queued; enqueue it again");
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
      await updateEntry(context, key, entry.pullNumber, (current) => ({
        ...current,
        state: "merged",
        mergeCommit: outcome.commitId,
        error: undefined,
      }));
    } else {
      await failEntry(context, key, entry, outcome.message);
    }
  } catch (error) {
    log.error("merge queue entry failed", { repo: key, pull: entry.pullNumber, error });
    await failEntry(
      context,
      key,
      entry,
      error instanceof Error ? error.message : "The merge failed",
    );
  } finally {
    if (renewing) clearInterval(renewing);
  }
}
