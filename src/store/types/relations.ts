/**
 * A relation between two issues, each end named by its repository (0110).
 *
 * 0082 and 0093 kept the relation inside the repository's records because both ends had to
 * be in that repository. A row whose ends can be in different repositories belongs to
 * neither of them: kept in one, the other side would have to scan every repository it can
 * see to answer its half (0023, 0071). So the row lives in one table that names both ends,
 * and every direction is an index lookup on that table.
 */

import type { Versioned } from "./core";

export type RelationKind = "blocks" | "subtask";

/**
 * One relation, read `from <kind> to`: `from` blocks `to`, or `from` is the parent of `to`.
 *
 * The row is a cross-reference, not an edit of the far record: both ends are named, both
 * are read when it is drawn, and either may withdraw it (0110).
 */
export interface RelationRecord extends Versioned {
  /** `${kind}:${fromScope}#${fromNumber}>${toScope}#${toNumber}` — the row names both ends. */
  id: string;
  kind: RelationKind;
  /** The near end: the blocker for `blocks`, the parent for `subtask`. */
  fromScope: string;
  fromNumber: number;
  /** The far end: the issue being blocked, or the child. */
  toScope: string;
  toNumber: number;
  createdBy: string;
  createdAt: number;
}

export interface RelationTable {
  get(id: string): Promise<RelationRecord | undefined>;
  /** Every row with this issue on either end, in id order. One indexed read, both directions. */
  touching(scope: string, number: number): Promise<RelationRecord[]>;
  /** Write the row and, atomically, whatever else the caller hands over (the audit row). */
  putWith(record: RelationRecord, statements?: readonly unknown[]): Promise<RelationRecord>;
  deleteWith(id: string, statements?: readonly unknown[]): Promise<void>;
}

/**
 * The id of a relation: both ends and the kind, so adding the same one twice is the same
 * row rather than a duplicate (0110). `0014`'s CHECK holds a row to the same shape.
 */
export function relationId(
  kind: RelationKind,
  from: { scope: string; number: number },
  to: { scope: string; number: number },
): string {
  return `${kind}:${from.scope}#${from.number}>${to.scope}#${to.number}`;
}
