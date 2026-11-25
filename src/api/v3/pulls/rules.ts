import { type ReviewHold } from "../../../policy/approvals";
import {
  acceptsContributions,
  isProposalRef,
  proposalOwner,
  proposalRef,
} from "../../../policy/proposals";
import type { ProtectionRecord, RepoStore } from "../../../store/types";

export async function protectionFor(
  repo: RepoStore,
  refname: string,
): Promise<ProtectionRecord | undefined> {
  // 0050: protection rules never match `pr/*`. A `refs/heads/*` rule is written for the
  // branches a maintainer pushes to, and swallowing proposal branches with it would block
  // the merge that deletes them (0056) and the direct push a maintainer may make (0055).
  if (isProposalRef(refname)) return undefined;
  return (await repo.protections.list()).find((rule) =>
    rule.pattern.endsWith("*")
      ? refname.startsWith(rule.pattern.slice(0, -1))
      : rule.pattern === refname,
  );
}

/**
 * Whether this caller may open the pull request for its own proposal branch (0049).
 *
 * A contributor has no write on the repository, so the ordinary "the branch is yours
 * because the repository is" test refuses the one route 0049 keeps for them. The branch
 * namespace is the permission: `pr/<login>/…` is the caller's, which is what
 * `post_receive` opened the draft from in the first place. The draft is created there
 * best effort, so this route is also the way back when that call never arrived.
 */
export function mayOpenProposal(
  meta: { key: string; acceptOutsideContributions?: boolean },
  login: string,
  headRepo: string,
  ref: string,
): boolean {
  if (headRepo !== meta.key) return false;
  const owner = proposalOwner(proposalRef(ref));
  return owner !== undefined && owner === login && acceptsContributions(meta);
}

/** The hold in the gate's vocabulary, naming every reviewer whose objection is standing. */
export function holdMessage(holds: ReviewHold[]): string {
  const names = holds.map((hold) => `@${hold.login}`);
  const who =
    names.length === 1 ? names[0] : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
  return names.length === 1
    ? `Changes requested by ${who}; merging waits for their approval or a dismissal`
    : `Changes requested by ${who}; merging waits for their approvals or a dismissal`;
}
