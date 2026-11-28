/** Issues, their comments and labels, and the shared number sequence. */

import type { Attachment } from "./attachments";
import type { Actor, Versioned } from "./core";

/**
 * The priority ladder (0094): four fixed words, ordered.
 *
 * Fixed words rather than custom fields, and no "none": an issue without a priority has no
 * `priority` at all, so a record cannot claim a state the ladder does not have.
 */
export const PRIORITIES = ["low", "medium", "high", "urgent"] as const;

export type IssuePriority = (typeof PRIORITIES)[number];

/**
 * The status ladder (0114): five fixed words, in board order.
 *
 * A stage of work is a decision a person makes, not a fact the forge already records, so it
 * lives on the issue rather than in a board's column. There is no `maybe`: an issue with no
 * status is drawn in Untriaged, and `Done` is `state: "closed"`, so nothing can claim to be
 * untriaged and triaged at once.
 */
export const ISSUE_STATUSES = ["not_now", "todo", "in_progress", "on_hold", "in_review"] as const;

export type IssueStatus = (typeof ISSUE_STATUSES)[number];

export interface IssueRecord extends Versioned {
  number: number;
  title: string;
  body: string;
  state: "open" | "closed";
  locked: boolean;
  author: Actor;
  assignees: string[];
  labels: string[];
  milestone?: number;
  /** Absent is unset; there is no stored "none" (0094). */
  priority?: IssuePriority;
  /**
   * Absent is Untriaged, which 0114 makes the default rather than a rung: "maybe" is not in
   * `ISSUE_STATUSES`, so a record cannot store the untriaged state beside the triaged one.
   */
  status?: IssueStatus;
  /** Seconds at UTC midnight, the unit `MilestoneRecord.dueOn` uses (0094). */
  startOn?: number;
  dueOn?: number;
  commentCount: number;
  createdAt: number;
  updatedAt: number;
  closedAt?: number;
  attachments?: Attachment[];
}

export interface CommentRecord extends Versioned {
  subjectType: "issue" | "pull";
  subjectNumber: number;
  author: Actor;
  body: string;
  /**
   * Files the comment carries (0099). The same ledger an issue has, on the record that owns
   * it: a comment is a record too, and a list here needs no second write when it goes.
   */
  attachments?: Attachment[];
  createdAt: number;
  updatedAt: number;
}

/**
 * One reference a record's text made, as the console reads it back (0071).
 *
 * A reference is recorded when the text is written — an issue or pull body, or a comment —
 * so this is a row lookup and not a scan. `kind`, `title` and `state` are filled for a
 * target inside the same repository; a cross-repository row leaves them absent at the store,
 * and the links route fills them only for a caller who may read the target repository (0090).
 */
export interface IssueLink {
  /** Repository key the reference names. */
  scope: string;
  number: number;
  kind?: "issue" | "pull";
  title?: string;
  state?: string;
  /** A pull that is still a draft; the pane draws its own state, not "Open" (0090). */
  draft?: boolean;
}

export interface LabelRecord extends Versioned {
  name: string;
  color: string;
  description: string;
}

export interface MilestoneRecord extends Versioned {
  number: number;
  title: string;
  description: string;
  state: "open" | "closed";
  dueOn?: number;
  createdAt: number;
  updatedAt: number;
  creator?: Actor;
}

export interface CounterRecord extends Versioned {
  /** `issue` or `pull`. */
  next: number;
}
