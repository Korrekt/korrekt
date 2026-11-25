/**
 * Moving a proposal pull request's head, and closing it when its branch goes (0054, 0056).
 */

import { computePullStats } from "../../api/v3/helpers";
import { log } from "../../lib/logger";
import type { PullRecord } from "../../store/types";
import type { ProposalPolicyOptions } from "./types";

/**
 * Move the recorded head. Compare-and-set in a small loop because the merge queue, a
 * review route and this hook write the same record.
 */
export async function recordHead(
  options: ProposalPolicyOptions,
  repoKey: string,
  branch: string,
  sha: string,
  now: number,
): Promise<PullRecord | undefined> {
  const { store, enroute } = options;
  const repo = store.repo(repoKey);

  for (let attempt = 0; attempt < 5; attempt++) {
    const current = (await repo.pulls.list()).find(
      (pull) => pull.state === "open" && pull.headRef === branch,
    );
    if (!current) return undefined;
    if (current.headSha === sha && current.lastPushAt === now) return current;

    // Measured before the write, so the new head never appears in a list without its
    // size. A failure leaves the old `stats` stale, which readers treat as unmeasured.
    const stats = await computePullStats(enroute, repoKey, {
      number: current.number,
      headSha: sha,
      baseSha: current.baseSha,
      ...(current.headRepo !== undefined ? { headRepo: current.headRepo } : {}),
    });
    const next: PullRecord = {
      ...current,
      headSha: sha,
      updatedAt: now,
      lastPushAt: now,
      version: current.version + 1,
      ...(stats ? { stats } : {}),
    };
    try {
      await repo.pulls.put(next, current.version);
      // 0054: a push never resets the draft state, so `draft` is carried through
      // untouched rather than recomputed.
      return next;
    } catch {
      // Another writer got there first; re-read and retry.
    }
  }

  log.warn("could not record the new head of a proposal", { repo: repoKey, branch });
  return undefined;
}

export async function closeForBranch(
  options: ProposalPolicyOptions,
  repoKey: string,
  branch: string,
  now: number,
): Promise<PullRecord | undefined> {
  const { store } = options;
  const repo = store.repo(repoKey);
  const current = (await repo.pulls.list()).find(
    (pull) => pull.state === "open" && pull.headRef === branch,
  );
  if (!current) return undefined;

  const next: PullRecord = {
    ...current,
    state: "closed",
    closedAt: now,
    updatedAt: now,
    version: current.version + 1,
  };
  try {
    await repo.pulls.put(next, current.version);
    return next;
  } catch {
    log.warn("could not close the pull request of a deleted proposal", {
      repo: repoKey,
      branch,
    });
    return undefined;
  }
}
