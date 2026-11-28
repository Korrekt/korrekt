/** Boards, their columns and their cards (0085, 0088), and the reactions beside them (0081). */

import type { Versioned } from "./core";
import type { ReactionContent } from "./people";

/**
 * A project board: a name, and the columns in the order they are drawn (0085).
 *
 * Columns live inside the project because they have no meaning apart from it, and their
 * order is the order they are displayed in. A card is a separate record, because moving
 * one is one write.
 */
export interface ProjectColumn {
  id: string;
  name: string;
}

export interface ProjectRecord extends Versioned {
  /** Set for an organisation board (0088); a repository board leaves it out. */
  group?: string;
  name: string;
  body: string;
  state: "open" | "closed";
  columns: ProjectColumn[];
  createdBy: string;
  createdAt: number;
  updatedAt: number;
}

/**
 * One issue or pull on one board (0085).
 *
 * The id names the board and the subject, so an issue is on a board once and moving it is
 * an update rather than a second card. `position` orders cards inside a column.
 */
export interface ProjectCardRecord extends Versioned {
  projectId: string;
  /**
   * The column this card was filed in, which 0114 turns into a projection: from now on the
   * column is the issue's `status`, and a card is an ordering (`position`) on a board. The
   * field survives until the next slice migrates the rows; nothing new may read it.
   */
  columnId: string;
  subjectKind: "issue" | "pull";
  subjectNumber: number;
  /**
   * Which repository the subject lives in (0088). An organisation board spans repositories,
   * so a card has to say which one; a repository board leaves it out, because its board
   * already is the answer.
   */
  repository?: string;
  position: number;
  createdAt: number;
  updatedAt: number;
}

export interface ReactionRecord extends Versioned {
  subjectKind: "issue" | "comment";
  /** The issue or pull number the subject belongs to. */
  subjectNumber: number;
  /** Set for a comment: the comment's numeric id. */
  commentId?: string;
  login: string;
  content: ReactionContent;
  createdAt: number;
}
