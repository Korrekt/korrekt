/**
 * What a proposal *is*, from the branch name alone: the namespace, the quota, and the
 * pulls a repository holds under it (0049–0057).
 */

import type { PullRecord } from "../../store/types";

/** The namespace 0050 settles on, as a full refname prefix. */
export const PROPOSAL_PREFIX = "refs/heads/pr/";

/** Open proposals one account may hold per repository (0053). */
export const PROPOSAL_QUOTA = 10;

/** Idle seconds after which an unreferenced proposal branch is deleted (0053). */
export const PROPOSAL_IDLE_SECONDS = 90 * 24 * 60 * 60;

export const BRANCH_PREFIX = "refs/heads/";

/**
 * The account a proposal branch belongs to, from its name alone.
 *
 * 0050 makes the owner segment part of the branch name at creation and says it never
 * changes, so the name is the authority: a handle edited afterwards does not hand the
 * branch to whoever now holds the old login, and does not lock the branch out of the
 * namespace it was created in.
 */
export function proposalOwner(refname: string): string | undefined {
  if (!refname.startsWith(PROPOSAL_PREFIX)) return undefined;
  const [owner, ...rest] = refname.slice(PROPOSAL_PREFIX.length).split("/");
  if (!owner || rest.join("/") === "") return undefined;
  return owner;
}

export function isProposalRef(refname: string): boolean {
  return proposalOwner(refname) !== undefined;
}

/** `refs/heads/pr/dana/fix/x` → `pr/dana/fix/x`: the form a pull request stores. */
export function proposalBranch(refname: string): string {
  return refname.slice(BRANCH_PREFIX.length);
}

/** `pr/dana/fix/x` → `refs/heads/pr/dana/fix/x`. */
export function proposalRef(branch: string): string {
  return `${BRANCH_PREFIX}${branch}`;
}

/**
 * Whether readers may open proposals here (0051, 0052).
 *
 * On for a repository with no record and for a record written before the switch existed.
 * A private repository's read set is the people it was granted to, so "on" is not an
 * invitation to strangers there.
 */
export function acceptsContributions(
  meta: { acceptOutsideContributions?: boolean } | undefined,
): boolean {
  return meta?.acceptOutsideContributions !== false;
}

/**
 * Every pull request whose head is a proposal branch of this repository.
 *
 * A head in another repository is excluded: its branch belongs to that repository's
 * proposal namespace, and counting it here would spend this one's quota on somebody
 * else's branch.
 */
export function proposalPulls(pulls: PullRecord[]): PullRecord[] {
  return pulls.filter(
    (pull) => pull.headRepo === undefined && isProposalRef(proposalRef(pull.headRef)),
  );
}

/** The open proposals one account holds, which is what the quota counts (0053). */
export function openProposalCount(pulls: PullRecord[], owner: string): number {
  return proposalPulls(pulls).filter(
    (pull) => pull.state === "open" && proposalOwner(proposalRef(pull.headRef)) === owner,
  ).length;
}

export interface ProposalSummary {
  number: number;
  owner: string;
  branch: string;
  draft: boolean;
  state: PullRecord["state"];
  headSha: string;
  createdAt: number;
  lastPushAt?: number;
}

/**
 * The open proposals of a repository, oldest first, with the owner lifted out of the
 * branch name so a UI does not have to parse it and the API keeps its `gh` shapes.
 */
export function listProposals(pulls: PullRecord[]): ProposalSummary[] {
  return proposalPulls(pulls)
    .filter((pull) => pull.state === "open")
    .sort((left, right) => left.number - right.number)
    .map((pull) => ({
      number: pull.number,
      owner: proposalOwner(proposalRef(pull.headRef)) ?? pull.author.login,
      branch: pull.headRef,
      draft: pull.draft,
      state: pull.state,
      headSha: pull.headSha,
      createdAt: pull.createdAt,
      ...(pull.lastPushAt !== undefined ? { lastPushAt: pull.lastPushAt } : {}),
    }));
}
