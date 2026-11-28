import { PRIORITIES } from "../../store/types";
import { Icon } from "../icons";
import type { SubtaskSummary } from "../pages";
import { endOf, RelationRef } from "./relation-ref";

/** The same four words the store holds, listed from the top: that is how they rank (0094). */
const WORDS = [...PRIORITIES].reverse();

/**
 * Priority is a word, not a state pill: colour here means state (open, closed, merged), so
 * the four rungs are ranked by weight — bold, plain, muted, faint — and the word itself
 * carries the meaning (0094).
 */
function PriorityWord(props: { priority?: string | null }) {
  if (!props.priority) return <span class="muted">none</span>;
  if (props.priority === "urgent") return <b>{props.priority}</b>;
  if (props.priority === "high") return <span>{props.priority}</span>;
  if (props.priority === "medium") return <span class="muted">{props.priority}</span>;
  return <span class="faint">{props.priority}</span>;
}

/**
 * The schedule facts: priority, the two dates, the parent and the subtasks (0094, 0093).
 *
 * Each row carries its value and, for a writer, the picker that changes it — the same
 * rhythm every other facts row keeps. A subtask is a normal issue, so the row counts the
 * children the relation names and links to them; it never adds one, because a child is
 * created as an issue and then given a parent.
 */
export function IssueScheduleFacts(props: {
  base: string;
  /** This issue's repository key, so a relation at home keeps its bare number (0110). */
  repo: string;
  number: number;
  next: string;
  canWrite?: boolean;
  priority?: string | null;
  startOn?: string | null;
  dueOn?: string | null;
  /** The parent's number when it is in this repository (0093). */
  parent?: number | null;
  /** The parent in full when it is elsewhere; `parent` is null then (0110). */
  parentRef?: string | null;
  subtasks?: SubtaskSummary[];
}) {
  const subtasks = props.subtasks ?? [];
  const closed = subtasks.filter((subtask) => subtask.state === "closed").length;
  const next = props.next;
  // `parent` is the number at home; `parent_ref` names a parent elsewhere (0110). The ref
  // is preferred only when there is no number, so a local relation keeps its bare `#12`.
  const parent = props.parent
    ? { repository: props.repo, number: props.parent }
    : props.parentRef
      ? endOf(props.parentRef)
      : undefined;

  return (
    <>
      <div class="con__fact">
        <dt>Priority</dt>
        <dd class="cluster" style="gap: var(--s2)">
          <PriorityWord priority={props.priority} />
          {props.canWrite ? (
            <details class="facts-picker">
              <summary aria-label="Edit priority" title="Edit priority">
                <Icon name="gear" size={14} />
              </summary>
              <form
                class="facts-panel facts-panel--row"
                method="post"
                action={`${props.base}/issues/${props.number}/priority`}
              >
                <input type="hidden" name="return_to" value={next} />
                <select class="select select--narrow" name="priority" aria-label="Priority">
                  <option value="" selected={!props.priority}>
                    No priority
                  </option>
                  {WORDS.map((word) => (
                    <option value={word} selected={props.priority === word}>
                      {word}
                    </option>
                  ))}
                </select>
                <button class="btn btn--sm" type="submit">
                  Apply
                </button>
              </form>
            </details>
          ) : null}
        </dd>
      </div>

      {/* A date is a day, so both ends read as days and an unset end is said in words
          rather than drawn as an empty slot (0094). */}
      <div class="con__fact">
        <dt>Dates</dt>
        <dd class="cluster" style="gap: var(--s2)">
          {props.startOn || props.dueOn ? (
            <>
              <span class="muted">start</span>
              <span class="num">{props.startOn ?? "—"}</span>
              <span class="muted">due</span>
              <span class="num">{props.dueOn ?? "—"}</span>
            </>
          ) : (
            <span class="muted">no start or due date</span>
          )}
          {props.canWrite ? (
            <details class="facts-picker">
              <summary aria-label="Edit dates" title="Edit dates">
                <Icon name="gear" size={14} />
              </summary>
              <form
                class="facts-panel"
                method="post"
                action={`${props.base}/issues/${props.number}/dates`}
              >
                <input type="hidden" name="return_to" value={next} />
                <div class="facts-panel__list">
                  <label class="cluster">
                    <span class="muted">Start</span>
                    <input class="input" type="date" name="start_on" value={props.startOn ?? ""} />
                  </label>
                  <label class="cluster">
                    <span class="muted">Due</span>
                    <input class="input" type="date" name="due_on" value={props.dueOn ?? ""} />
                  </label>
                </div>
                <div class="facts-panel__actions">
                  <button class="btn btn--sm btn--primary" type="submit">
                    Apply
                  </button>
                </div>
              </form>
            </details>
          ) : null}
        </dd>
      </div>

      <div class="con__fact">
        <dt>Parent</dt>
        <dd class="cluster" style="gap: var(--s2); min-width: 0">
          {parent ? (
            <RelationRef
              base={props.base}
              repo={props.repo}
              repository={parent.repository}
              number={parent.number}
            />
          ) : (
            <span class="muted">none</span>
          )}
          {props.canWrite ? (
            <details class="facts-picker">
              <summary aria-label="Edit parent" title="Edit parent">
                <Icon name="gear" size={14} />
              </summary>
              <form
                class="facts-panel"
                method="post"
                action={`${props.base}/issues/${props.number}/parent`}
              >
                <input type="hidden" name="return_to" value={next} />
                <div class="facts-panel__list">
                  <label class="field">
                    <span class="field__label">Parent issue</span>
                    <input
                      class="input"
                      name="number"
                      placeholder="#"
                      aria-label="Parent issue"
                      value={props.parent ? String(props.parent) : (props.parentRef ?? "")}
                    />
                    {/* The number alone names this repository; a parent elsewhere is
                        written the way a person writes it (0110). */}
                    <span class="field__hint">12, or owner/name#12 in another repository</span>
                  </label>
                </div>
                <div class="facts-panel__actions">
                  <button class="btn btn--sm btn--primary" type="submit">
                    Apply
                  </button>
                </div>
              </form>
            </details>
          ) : null}
        </dd>
      </div>

      {props.subtasks ? (
        <div class="con__fact">
          <dt>Subtasks</dt>
          <dd class="stack stack--tight">
            {subtasks.length === 0 ? (
              <span class="muted">none</span>
            ) : (
              <>
                <span class="small">
                  <span class="num">
                    {closed} of {subtasks.length}
                  </span>{" "}
                  closed
                </span>
                {subtasks.map((subtask) => (
                  <div class="cluster" style="gap: var(--s2); min-width: 0">
                    <RelationRef
                      base={props.base}
                      repo={props.repo}
                      repository={subtask.repository}
                      number={subtask.number}
                    />
                    <span class="muted">{subtask.title}</span>
                    {subtask.state === "closed" ? (
                      <span class="pill pill--shut">Closed</span>
                    ) : null}
                    {subtask.priority ? <PriorityWord priority={subtask.priority} /> : null}
                    {/* Beside the word rather than in a column: the rail is narrow, and a
                        right-aligned date wrapped onto its own line there. */}
                    {subtask.due_on ? <span class="faint num">{subtask.due_on}</span> : null}
                  </div>
                ))}
              </>
            )}
          </dd>
        </div>
      ) : null}
    </>
  );
}
