import { ISSUE_STATUSES } from "../../store/types";

/** One direct subtask, as the relation route answers it (0093, 0110). */
export interface SubtaskSummary {
  number: number;
  /** `owner/name`; a subtask may live away from the parent (0110). */
  repository: string;
  repository_url: string;
  title: string;
  state: string;
  priority: string | null;
  due_on: string | null;
  html_url: string;
}

export interface IssueSummary {
  number: number;
  /**
   * The repository this row came from, on a list that spans them (0112). Absent in a
   * repository console, where every row is the page's own repository and a bare `#12`
   * already says which record it is.
   */
  repo?: string;
  title: string;
  state: string;
  user?: { login: string } | null;
  labels: Array<{ name: string; color: string }>;
  assignees?: Array<{ login: string }>;
  /** The milestone's own number and due date: the Gantt groups and dates by them (0097). */
  milestone?: { number?: number; title: string; due_on?: string | null } | null;
  comments: number;
  updated_at: string;
  /** When the issue closed; a closed card's age is read from here, not from `updated_at`. */
  closed_at?: string | null;
  /** The stage of work (0114). Absent is Untriaged, because the word is never stored. */
  status?: string | null;
  /** GitHub's `reactions` object (0081). */
  reactions?: Record<string, number>;
  /** Korrekt's own fields (0094); null is unset, never a stored word. */
  priority?: string | null;
  start_on?: string | null;
  due_on?: string | null;
  /** The parent issue's number, when this one is a subtask in the same repository (0093). */
  parent?: number | null;
  /** A parent in another repository, named `owner/name#12`; null when it is here (0110). */
  parent_ref?: string | null;
  /** The children the relation names, read for the selected record only. */
  subtasks?: SubtaskSummary[];
  pull_request?: unknown;
}

export function IssueNav(props: { base: string; active: "issues" | "labels" | "milestones" }) {
  const link = (key: "issues" | "labels" | "milestones", label: string, href: string) => {
    const active = props.active === key;
    return (
      <a class="subtab" href={href} aria-current={active ? "page" : undefined}>
        {label}
      </a>
    );
  };

  return (
    <nav class="subtabs" aria-label="Issues">
      {link("issues", "Issues", `${props.base}/issues`)}
      {link("labels", "Labels", `${props.base}/labels`)}
      {link("milestones", "Milestones", `${props.base}/milestones`)}
    </nav>
  );
}

/** The board's words in a person's spelling; the stored value stays the five-word ladder. */
const STATUS_LABELS: Record<string, string> = {
  not_now: "Not now",
  todo: "Todo",
  in_progress: "In progress",
  on_hold: "On hold",
  in_review: "In review",
};

export function StatusField(props: { value?: string | null }) {
  return (
    <label class="field">
      <span class="field__label">Status</span>
      <select class="select" name="status">
        <option value="">Untriaged — no status yet</option>
        {ISSUE_STATUSES.map((word) => (
          <option value={word} selected={props.value === word}>
            {STATUS_LABELS[word] ?? word}
          </option>
        ))}
      </select>
    </label>
  );
}
