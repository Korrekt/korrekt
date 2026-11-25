/** The push a proposal path reacts to, and the policy the hook calls. */

import type { EnrouteClient } from "../../enroute/api/client";
import type { RefCommand } from "../../enroute/hooks/codec";
import type { Store } from "../../store/types";

/** What a landed push leaves behind for the proposal path. */
export interface ProposalPush {
  repoKey: string;
  /**
   * Who pushed. `login` is present only when `authorize` issued a contributor grant, which
   * is the only case where the hook knows the handle; a maintainer's push carries the
   * subject alone, and the branch name names the owner.
   */
  actor: { sub: string; login?: string };
  commands: RefCommand[];
  now: number;
}

export interface ProposalPolicy {
  /** Open proposals an account holds here, for the quota decision on `pre_receive`. */
  openCount(repoKey: string, login: string): Promise<number>;
  /** Record what landed. Returns the `post_receive` lines for whoever pushed. */
  afterPush(push: ProposalPush): Promise<string[]>;
}

export interface ProposalPolicyOptions {
  store: Store;
  /**
   * Only the calls a proposal needs, so a test does not fake a whole client. The diff
   * calls measure the new head: a draft written here must carry its size, or the list
   * that shows it would have to say "not measured" for work it just saw.
   */
  enroute: Pick<
    EnrouteClient,
    "listRefs" | "updateRefs" | "listCommits" | "findMergeBases" | "diffCommit" | "getObject"
  >;
  publicUrl: string;
}
