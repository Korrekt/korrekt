/** The idle sweep: branches nobody can reach any more go (0053). */

import { log } from "../../lib/logger";
import { isProposalRef, proposalBranch, proposalPulls } from "./shared";
import { PROPOSAL_IDLE_SECONDS, PROPOSAL_PREFIX } from "./shared";
import type { ProposalPolicyOptions } from "./types";

/**
 * Delete proposal branches that nobody can reach any more (0053).
 *
 * The condition is both halves of the decision: no open pull request *and* no push for
 * ninety days. With the 1:1 mapping a branch with an open pull request is still a live
 * proposal however old it is, so this removes the leftovers of a close whose branch
 * delete failed, not abandoned work.
 */
export async function expireProposalBranches(
  options: ProposalPolicyOptions,
  repoKey: string,
  now: number,
): Promise<string[]> {
  const { store, enroute } = options;
  const pulls = await store.repo(repoKey).pulls.list();
  if (!proposalPulls(pulls).length) return [];

  let refs;
  try {
    refs = (await enroute.listRefs(repoKey, [PROPOSAL_PREFIX])).refs;
  } catch (error) {
    log.warn("could not list proposal branches to expire", {
      repo: repoKey,
      error: error instanceof Error ? error.message : String(error),
    });
    return [];
  }

  const messages: string[] = [];
  for (const ref of refs) {
    if (!isProposalRef(ref.name)) continue;
    const branch = proposalBranch(ref.name);
    const related = pulls.filter((pull) => pull.headRef === branch);
    if (related.some((pull) => pull.state === "open")) continue;

    const last = related.length
      ? related.reduce((latest, pull) => Math.max(latest, pull.lastPushAt ?? pull.updatedAt), 0)
      : (ref.updatedAt ?? 0);
    if (last === 0 || now - last < PROPOSAL_IDLE_SECONDS) continue;

    try {
      await enroute.updateRefs(repoKey, [{ refname: ref.name, oldObjectId: ref.objectId }]);
      messages.push(`Deleted idle proposal branch ${branch}`);
    } catch (error) {
      log.warn("could not delete an idle proposal branch", {
        repo: repoKey,
        branch,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  return messages;
}
