/**
 * Priority, the two dates and the status, as the issue routes read and write them (0094,
 * 0114).
 *
 * GitHub has no such fields on an issue, so their grammar is Korrekt's own: a date is a
 * date (`2026-12-01`), never a timestamp, a priority is one of four words, and a status is
 * one of the five on the ladder. A value that is none of those is refused with a sentence a
 * person can act on, not silently dropped.
 */

import {
  ISSUE_STATUSES,
  PRIORITIES,
  type IssuePriority,
  type IssueStatus,
} from "../../../store/types";

const DATE = /^\d{4}-\d{2}-\d{2}$/;

export type FieldValue<T> = { ok: true; value: T } | { ok: false; message: string };

function invalidDate(name: string): FieldValue<never> {
  return { ok: false, message: `${name} must be a date like 2026-12-01.` };
}

/**
 * `2026-12-01` → seconds at UTC midnight, the unit `MilestoneRecord.dueOn` already uses.
 * `null` or `""` clears the field; `undefined` leaves it alone.
 */
export function readDate(name: string, value: unknown): FieldValue<number | null | undefined> {
  if (value === undefined) return { ok: true, value: undefined };
  if (value === null || value === "") return { ok: true, value: null };
  if (typeof value !== "string" || !DATE.test(value)) return invalidDate(name);
  const at = Date.parse(`${value}T00:00:00Z`);
  // `2026-02-31` parses as March; a day that does not exist is a typo, not a rounding.
  if (!Number.isFinite(at) || new Date(at).toISOString().slice(0, 10) !== value) {
    return { ok: false, message: `${name} is not a day that exists.` };
  }
  return { ok: true, value: Math.floor(at / 1000) };
}

export function readPriority(value: unknown): FieldValue<IssuePriority | null | undefined> {
  if (value === undefined) return { ok: true, value: undefined };
  if (value === null || value === "") return { ok: true, value: null };
  if (typeof value === "string" && (PRIORITIES as readonly string[]).includes(value)) {
    return { ok: true, value: value as IssuePriority };
  }
  return { ok: false, message: `priority must be one of ${PRIORITIES.join(", ")}.` };
}

/**
 * The status ladder (0114). `null` or `""` clears it back to Untriaged, which is the absence
 * of a status rather than a word the store may hold.
 */
export function readStatus(value: unknown): FieldValue<IssueStatus | null | undefined> {
  if (value === undefined) return { ok: true, value: undefined };
  if (value === null || value === "") return { ok: true, value: null };
  if (typeof value === "string" && (ISSUE_STATUSES as readonly string[]).includes(value)) {
    return { ok: true, value: value as IssueStatus };
  }
  return { ok: false, message: `status must be one of ${ISSUE_STATUSES.join(", ")}.` };
}

/**
 * The audit detail of a status change. An absent end is omitted rather than written as a
 * word: `maybe` is not in the vocabulary, so no record — audit included — stores it.
 */
export function statusDetail(from?: IssueStatus, to?: IssueStatus): Record<string, string> {
  return { ...(from ? { from } : {}), ...(to ? { to } : {}) };
}

/** The same facts on the way out: a date, or null, and never a midnight the reader sorts by. */
export function dateJson(seconds: number | undefined): string | null {
  return seconds === undefined ? null : new Date(seconds * 1000).toISOString().slice(0, 10);
}

/**
 * A start after the due date is refused, on the merged record rather than on the request:
 * a patch that sets one end must be checked against the other end already stored.
 */
export function deadlineProblem(startOn?: number, dueOn?: number): string | undefined {
  if (startOn === undefined || dueOn === undefined || startOn <= dueOn) return undefined;
  return "start_on is after due_on; a start date cannot come after its deadline.";
}
