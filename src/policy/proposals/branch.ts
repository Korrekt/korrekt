/**
 * Deleting a proposal branch, which is housekeeping after a decision that ran through
 * policy rather than a policy bypass (0056).
 */

import type { EnrouteClient } from "../../enroute/api/client";
import { log } from "../../lib/logger";
import type { PullRecord } from "../../store/types";
import { isProposalRef, proposalRef } from "./shared";

/**
 * Delete a proposal branch with an ordinary ref update (0056).
 *
 * Not a `UpdateRefs` that skips policy by accident: it is housekeeping after a decision
 * that ran through policy (the close or merge), and `pre_receive` never runs for a merge
 * anyway — which is exactly why merges are commits Korrekt pushes and this is not.
 */
export async function deleteProposalBranch(
  enroute: Pick<EnrouteClient, "listRefs" | "updateRefs">,
  repoKey: string,
  pull: PullRecord,
): Promise<boolean> {
  const refname = proposalRef(pull.headRef);
  if (!isProposalRef(refname)) return false;

  try {
    // The tip, not `pull.headSha`: a push that arrived after the last recorded head
    // leaves the record behind the branch, and a delete named by a stale id is refused.
    const { refs } = await enroute.listRefs(repoKey, [refname]);
    const tip = refs.find((ref) => ref.name === refname)?.objectId ?? pull.headSha;
    await enroute.updateRefs(repoKey, [{ refname, oldObjectId: tip }]);
    return true;
  } catch (error) {
    // The pull request is already closed as far as every reader is concerned; a branch
    // that outlives it is the sweep's problem, and failing the request over it would make
    // `gh pr close` look broken for a reason it cannot fix.
    log.warn("could not delete a proposal branch", {
      repo: repoKey,
      branch: pull.headRef,
      error: error instanceof Error ? error.message : String(error),
    });
    return false;
  }
}
