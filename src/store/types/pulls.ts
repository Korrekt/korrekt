/** Pull requests, reviews, review comments, protection rules and the merge queue. */

import type { Actor, Versioned } from "./core";

/**
 * Diff totals for one head/base pair, cached on the pull request.
 *
 * The head is the key as well as the value: a push moves `headSha`, and a record whose
 * `stats.headSha` no longer matches is treated as having none, exactly like a record
 * written before this field existed.
 */
export interface PullStats {
  headSha: string;
  baseSha: string;
  additions: number;
  deletions: number;
  changedFiles: number;
  /**
   * Commits the base lacks, counted during the same walk that measured the diff.
   *
   * Absent when the walk never reached the merge base inside the page bound: a pull with
   * more commits than were read has no honest total here, and `null` in JSON says "not
   * measured" where a capped number would claim to be the whole history. The walk is
   * capped for the same reason `/pulls/:n/commits` is.
   */
  commits?: number;
}

export interface PullRecord extends Versioned {
  number: number;
  /** Set through the issue lock route, which is where `gh pr lock` points (D24-adjacent). */
  locked?: boolean;
  title: string;
  body: string;
  state: "open" | "closed" | "merged";
  draft: boolean;
  author: Actor;
  headRef: string;
  headSha: string;
  /**
   * The repository the head branch lives in, when it is not this one. Absent means the head
   * is a branch of this repository.
   *
   * `headSha` alone cannot say where to fetch the commit, so the edge has to be stored: a
   * reader that assumed the record's own repository would look for a commit it does not have.
   */
  headRepo?: string;
  baseRef: string;
  baseSha: string;
  mergedBy?: Actor;
  mergedAt?: number;
  mergeCommit?: string;
  /**
   * GitHub gives a pull request the same label and assignee semantics as an issue, and the
   * `issues/:number` label routes serve both. Optional so a record written before these
   * fields existed still loads: the projection is append-only and has no migration (D7).
   */
  labels?: string[];
  assignees?: string[];
  /** Logins asked to review, shown until they review (D32 routing). */
  requestedReviewers?: string[];
  /** Team ids asked to review, e.g. `acme/security`. */
  requestedTeams?: string[];
  closedAt?: number;
  createdAt: number;
  updatedAt: number;
  /**
   * When the head branch last moved, for a branch that lives here (0053).
   *
   * `updatedAt` is also touched by a title edit, so it cannot answer "was this pushed in
   * the last ninety days". Absent on a pull request whose head is somebody else's branch:
   * its pushes land in another repository and are recorded there.
   */
  lastPushAt?: number;
  /**
   * The size of the diff at `headSha`/`baseSha`. Absent on records written before it
   * existed and deliberately not refreshed by the list endpoints: they answer from the
   * store, and a missing value is filled by the next single-pull read.
   */
  stats?: PullStats;
}

export type ReviewState = "approved" | "changes_requested" | "commented";

export interface ReviewRecord extends Versioned {
  pullNumber: number;
  author: Actor;
  state: ReviewState;
  body: string;
  /** The head the review saw. A later push makes it stale. */
  commitId: string;
  submittedAt: number;
  /**
   * Which requirement an approval satisfies (0030): `floor`, or `rule:<id>`.
   *
   * Absent on records written before capacities existed, and on reviews that are
   * not approvals. It is a Korrekt extension: the GitHub review shape ignores it.
   */
  capacity?: string;
  /**
   * Set when a maintainer dismissed this verdict (0076). The record is kept: the
   * conversation shows what was asked and what lifted it. A dismissed approval no
   * longer counts, and an earlier verdict does not come back.
   */
  dismissedAt?: number;
  dismissedBy?: Actor;
  dismissalMessage?: string;
}

export interface ReviewCommentRecord extends Versioned {
  pullNumber: number;
  reviewId?: string;
  author: Actor;
  path: string;
  /** The last line the comment names; with `startLine` it is the end of a range (0101). */
  line?: number;
  side?: "LEFT" | "RIGHT";
  /** The first line of a multi-line comment; absent means the comment is `line` alone. */
  startLine?: number;
  startSide?: "LEFT" | "RIGHT";
  body: string;
  /**
   * The thread's first comment, when this one is a reply (0100). One level, like GitHub:
   * a reply to a reply names the same root, so a thread is a set and never a tree.
   */
  inReplyTo?: string;
  /**
   * When the thread was resolved, and by whom — set on the thread's root only (0100). A
   * reply carries neither; the thread it belongs to is the fact.
   */
  resolvedAt?: number;
  resolvedBy?: Actor;
  createdAt: number;
}

export interface TeamApprovalRuleRecord {
  /** Team ids of the form `group/slug`. */
  teams: string[];
  minApprovals: number;
}

export interface ProtectionRecord extends Versioned {
  /** An exact refname, or a prefix ending in `*`. */
  pattern: string;
  allowDirectPush: boolean;
  blockForce: boolean;
  blockDelete: boolean;
  requiredApprovals: number;
  dismissStale: boolean;
  requireUpToDate: boolean;
  /**
   * Additive review rules (D33). Every rule must be satisfied on top of
   * `requiredApprovals`; a rule naming a team that no longer exists blocks the merge.
   */
  approvalRules?: TeamApprovalRuleRecord[];
  /**
   * Check names that must end in `success` before a merge (D38). A name with no result at
   * all blocks: "nobody reported it" is not the same as "it passed".
   */
  requiredStatusChecks?: string[];
  /**
   * Every review thread on the pull must be resolved before it merges (0102).
   *
   * Absent means off, so a rule stored before this field existed keeps its behaviour and
   * needs no migration. A rule that sets it is answering a question about the conversation,
   * not about reviews: no review can satisfy it.
   */
  requireThreadResolution?: boolean;
}

export interface MergeQueueRecord extends Versioned {
  pullNumber: number;
  /** The head the enqueue saw; a later push fails the entry instead of merging it. */
  headSha: string;
  baseRef: string;
  enqueuedBy: Actor;
  enqueuedAt: number;
  state: "queued" | "merging" | "merged" | "failed" | "cancelled";
  error?: string;
  mergeCommit?: string;
  updatedAt: number;
}
