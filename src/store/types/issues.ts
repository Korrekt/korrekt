/** Issues, their comments, dependencies and labels, and the shared number sequence. */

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
  /** Seconds at UTC midnight, the unit `MilestoneRecord.dueOn` uses (0094). */
  startOn?: number;
  dueOn?: number;
  commentCount: number;
  createdAt: number;
  updatedAt: number;
  closedAt?: number;
  attachments?: Attachment[];
}

/**
 * One issue waiting on another (0082).
 *
 * A relation row rather than a list on either issue: the two directions are one fact, and
 * a list on one record would need a scan to answer the other. The id names both ends, so
 * adding the same dependency twice is the same row.
 */
export interface DependencyRecord extends Versioned {
  /** The issue that cannot proceed. */
  blockedNumber: number;
  /** The issue it waits for. */
  blockingNumber: number;
  createdBy: string;
  createdAt: number;
}

/**
 * One issue's direct parent (0093).
 *
 * A relation row like a dependency (0082), and the id is the child number: a child has at
 * most one parent, so "who is my parent" is one lookup and "who are my children" is a
 * filter over these rows rather than a scan of every issue. A parent that is itself a
 * child is refused at the route, which is where deeper nesting would have to be decided.
 */
export interface IssueParentRecord extends Versioned {
  childNumber: number;
  parentNumber: number;
  createdBy: string;
  createdAt: number;
}

/** The row that holds one child's parent (0093). */
export function parentId(childNumber: number): string {
  return `child:${childNumber}`;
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
