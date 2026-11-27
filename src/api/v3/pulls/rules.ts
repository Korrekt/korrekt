import type { RequirementState } from "../../../policy/approval-rules";
import { type ReviewHold } from "../../../policy/approvals";
import { THREADS_REQUIREMENT } from "../../../policy/merge";
import {
  acceptsContributions,
  isProposalRef,
  proposalOwner,
  proposalRef,
} from "../../../policy/proposals";
import type {
  ProtectionRecord,
  PullRecord,
  RepoStore,
  ReviewCommentRecord,
} from "../../../store/types";

import { threadsOf } from "./threads";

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

/** The anchor a blocked merge names: the conversation's place, as the console draws it (0101). */
export function threadAnchor(root: ReviewCommentRecord): string {
  if (root.line === undefined) return root.path;
  const lines =
    root.startLine !== undefined && root.startLine !== root.line
      ? `${root.startLine}-${root.line}`
      : `${root.line}`;
  return `${root.path}:${lines}`;
}

export interface ThreadState {
  /** One per conversation, resolved or not. */
  total: number;
  /** The roots still open, oldest first. */
  unresolved: ReviewCommentRecord[];
}

/**
 * The pull's conversations, counted by root (0102).
 *
 * A resolved root closes its whole thread and a reply carries no resolution of its own, so
 * counting roots is counting conversations. `threadsOf` is the grouping the console draws,
 * so the gate cannot count something other than what a reader sees.
 */
function threadState(comments: readonly ReviewCommentRecord[]): ThreadState {
  const threads = threadsOf(comments);
  return {
    total: threads.length,
    unresolved: threads
      .filter((thread) => thread.root.resolvedAt === undefined)
      .map((thread) => thread.root),
  };
}

/** The pull's conversations, when the base branch asks about them at all (0102). */
export async function pullThreads(
  repo: RepoStore,
  pull: Pick<PullRecord, "number">,
  rule: ProtectionRecord | undefined,
): Promise<ThreadState | undefined> {
  if (!rule?.requireThreadResolution) return undefined;
  const own = (await repo.reviewComments.list()).filter(
    (comment) => comment.pullNumber === pull.number,
  );
  return threadState(own);
}

/** The refusal names up to three threads and counts the rest; a person can go and read them. */
export function threadsMessage(unresolved: readonly ReviewCommentRecord[]): string {
  const anchors = unresolved.slice(0, 3).map(threadAnchor);
  const rest = unresolved.length - anchors.length;
  const count = unresolved.length;
  const plural = count === 1 ? "thread is" : "threads are";
  return `${count} review ${plural} unresolved: ${anchors.join(", ")}${
    rest > 0 ? ` and ${rest} more` : ""
  }`;
}

/**
 * The requirement row the merge pane lists beside the approval requirements (0102).
 *
 * It is shaped like an approval requirement so the pane draws it with the others, but no
 * review answers it: `viewerEligible` is false, so it is never offered as a capacity, and it
 * does not make reviews required where no approval rule does.
 */
export function threadRequirement(state: ThreadState): RequirementState {
  return {
    key: THREADS_REQUIREMENT,
    kind: "rule",
    mode: "floor",
    label: "All review threads resolved",
    need: state.total,
    have: state.total - state.unresolved.length,
    optional: false,
    blocking: true,
    satisfied: state.unresolved.length === 0,
    approvers: [],
    satisfiedBy: [],
    viewerEligible: false,
  };
}
