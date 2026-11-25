import type { EnrouteClient } from "../../../enroute/api/client";
import type { PullRecord, PullStats, RepoStore } from "../../../store/types";
import { ConflictError } from "../../../store/jsonl";
import { log } from "../../../lib/logger";
import { renderChanges } from "../diffs";

/** The part of a pull request a size is measured for. */
export type MeasuredPull = Pick<PullRecord, "number" | "headSha" | "baseSha"> & {
  headRepo?: string | undefined;
};

/**
 * How far the commit walk reads: three pages of a hundred, the same bound the REST
 * `/pulls/:n/commits` route has always had. Nothing here pages further, because a list
 * endpoint must not turn one store read into an unbounded history walk.
 */
const COMMIT_WALK_PAGE = 100;

const COMMIT_WALK_PAGES = 3;

/**
 * Commits the base lacks, or `undefined` when the bounded walk never reached the base.
 *
 * Returned undefined — not the page count — for a history longer than the bound: a cap
 * presented as the total is exactly the "confident number nobody measured" this module
 * refuses elsewhere. Undefined means "not counted", and the caller answers `null`.
 */
async function countCommitsAhead(
  enroute: Pick<EnrouteClient, "listCommits">,
  key: string,
  headSha: string,
  baseSha: string,
): Promise<number | undefined> {
  // A client fake without the call cannot be asked; that is "unknown", not zero.
  if (typeof enroute.listCommits !== "function") return undefined;
  let token = "";
  let count = 0;
  for (let page = 0; page < COMMIT_WALK_PAGES; page++) {
    const result = await enroute.listCommits(key, headSha, {
      limit: COMMIT_WALK_PAGE,
      pageToken: token,
    });
    for (const commit of result.commits) {
      if (commit.id === baseSha) return count;
      count++;
    }
    token = result.nextPageToken;
    if (!token) return undefined;
  }
  return undefined;
}

/**
 * The totals for one head/base pair, or `undefined` when there are none to claim.
 *
 * Undefined is a real answer: a head in another repository cannot be diffed here, and an
 * Enroute failure is "I could not measure", not "nothing changed". Callers answer `null`
 * for the three integers in that case, because a confident zero is indistinguishable from
 * an unmeasured pull and `gh pr list --json additions` printed it for every pull nobody
 * had opened. `commits` follows the same rule: a walk that did not reach the base leaves
 * the field absent rather than reporting the walk's cap as the count.
 */
export async function computePullStats(
  enroute: Pick<EnrouteClient, "findMergeBases" | "diffCommit" | "getObject" | "listCommits">,
  key: string,
  pull: MeasuredPull,
): Promise<PullStats | undefined> {
  // The head is not one of this repository's commits, so the diff cannot be read here
  // (the `/files` route refuses for the same reason).
  if (pull.headRepo !== undefined && pull.headRepo !== key) return undefined;
  // A caller wired with the reduced client the proposal tests use has no diff calls at
  // all; asking would throw for a reason that says nothing about the pull.
  if (typeof enroute.findMergeBases !== "function" || typeof enroute.diffCommit !== "function") {
    return undefined;
  }

  try {
    const bases = await enroute.findMergeBases(key, pull.headSha, pull.baseSha);
    const base = bases.baseCommitIds[0] ?? pull.baseSha;
    const diff = await enroute.diffCommit(key, pull.headSha, base);
    const rendered = await renderChanges({ enroute }, key, diff.changes);
    // Counted after the diff so a diff that cannot be read still answers "unmeasured"
    // with one warning rather than two. A failed walk only costs the count, never the
    // sizes: the two are separate facts, and one being unavailable is not the other's.
    let commits: number | undefined;
    try {
      commits = await countCommitsAhead(enroute, key, pull.headSha, base);
    } catch (error) {
      log.warn("could not count a pull request's commits", {
        repo: key,
        pull: pull.number,
        error: error instanceof Error ? error.message : String(error),
      });
    }
    return {
      headSha: pull.headSha,
      baseSha: pull.baseSha,
      additions: rendered.stats.reduce((total, stat) => total + stat.additions, 0),
      deletions: rendered.stats.reduce((total, stat) => total + stat.deletions, 0),
      changedFiles: diff.changes.length,
      ...(commits !== undefined ? { commits } : {}),
    };
  } catch (error) {
    log.warn("could not compute a pull request's size", {
      repo: key,
      pull: pull.number,
      error: error instanceof Error ? error.message : String(error),
    });
    return undefined;
  }
}

export function hasCurrentStats(pull: PullRecord): pull is PullRecord & { stats: PullStats } {
  return (
    pull.stats !== undefined &&
    pull.stats.headSha === pull.headSha &&
    pull.stats.baseSha === pull.baseSha
  );
}

/**
 * Whether the record's size carries a commit count for these tips.
 *
 * Separate from `hasCurrentStats` because the two measurements can arrive separately: a
 * record written before commit counts existed has correct sizes and no count, and a list
 * must keep answering the sizes while `commits` stays `null`.
 */
export function hasCurrentCommitCount(
  pull: PullRecord,
): pull is PullRecord & { stats: PullStats & { commits: number } } {
  return hasCurrentStats(pull) && pull.stats.commits !== undefined;
}

/**
 * Write the totals onto the record without touching `updatedAt`: a measurement must not
 * move the pull request up the "recently updated" sort.
 */
export async function storePullStats(
  repo: RepoStore,
  number: number,
  stats: PullStats,
): Promise<boolean> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const current = await repo.pulls.get(String(number));
    // The head moved while the diff was in flight; the measurement describes a version
    // that no longer exists, so the next writer measures the new one.
    if (!current || current.headSha !== stats.headSha || current.baseSha !== stats.baseSha) {
      return false;
    }
    // A later measurement of the same tips may have failed to count where an earlier one
    // succeeded, or vice versa. Keep the count that exists rather than trading a fact for
    // an absence; both describe the same head/base pair, so neither is stale.
    const next: PullStats =
      stats.commits === undefined && current.stats?.commits !== undefined
        ? { ...stats, commits: current.stats.commits }
        : stats;
    if (hasCurrentStats(current) && current.stats.commits === next.commits) return true;
    try {
      await repo.pulls.put(
        { ...current, stats: next, version: current.version + 1 },
        current.version,
      );
      return true;
    } catch (error) {
      if (!(error instanceof ConflictError)) throw error;
    }
  }
  return false;
}
