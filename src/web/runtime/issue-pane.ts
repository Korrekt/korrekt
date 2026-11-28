import type { AttachmentRow } from "../console/attachments";
import type { DependencyRow } from "../console/dependency";
import type { LinkedRecord } from "../console/linked";
import type { ThreadComment } from "../console/thread";
import type { IssueSummary } from "../pages";
import type { PaneFailure } from "../panes";
import type { Stage11 } from "./chain";
import type { WebContext } from "./types";

/** What the record pane needs for one issue: the record, its thread, its facts and its files. */
export interface IssuePaneRead {
  selected: (IssueSummary & { body?: string; created_at?: string }) | null;
  recordFailure?: PaneFailure;
  comments: ThreadComment[];
  commentsFailure?: PaneFailure;
  dependencies?: { blocked_by: DependencyRow[]; blocking: DependencyRow[] };
  attachments?: AttachmentRow[];
  links: LinkedRecord[];
  linksFailure?: PaneFailure;
  /** The repository's own label and assignee sets, for the pane's pickers (a writer only). */
  labels: Array<{ name: string; color: string }>;
  assignees: Array<{ login: string }>;
}

/**
 * One issue, read for the console's record pane.
 *
 * Two consoles show the same pane (0112) — the repository's and the page that spans
 * repositories — and a second reading of the same record would drift: the day it grows a
 * fact, one of them would not. Everything here is read through the API, so access is
 * decided once, by the endpoints, and a repository the reader cannot read answers nothing
 * to be selected.
 *
 * The list row is passed when the page already has it, because the row is the same document
 * the record route serves: that is one read instead of two for the common case.
 */
export function issuePaneRuntime(rt: Stage11) {
  const { apiAnswer, apiJson, recordLinks } = rt;

  async function readIssuePane(
    c: WebContext,
    key: string,
    number: number,
    options: { row?: (IssueSummary & { body?: string }) | null; canWrite?: boolean } = {},
  ): Promise<IssuePaneRead> {
    let selected: (IssueSummary & { body?: string; created_at?: string }) | null =
      options.row ?? null;
    let recordFailure: PaneFailure | undefined;
    // Only when the list did not yield the row is the record asked for by number — that is
    // what keeps a failed list from blanking a pane it can still fill.
    if (!selected) {
      const answer = await apiAnswer<IssueSummary & { body: string }>(
        c,
        `/repos/${key}/issues/${number}`,
      );
      if (answer.ok) selected = answer.data;
      else if (answer.status >= 500) recordFailure = { message: answer.message };
    }

    // The conversation belongs to the record the pane selected, so it is read with that
    // record and never for the whole list. A failed read leaves the record readable.
    let comments: ThreadComment[] = [];
    let commentsFailure: PaneFailure | undefined;
    if (selected) {
      const answer = await apiAnswer<ThreadComment[]>(
        c,
        `/repos/${key}/issues/${selected.number}/comments?per_page=100`,
      );
      if (answer.ok) comments = answer.data;
      else if (answer.status >= 500) commentsFailure = { message: answer.message };
    }

    // One read for the selected record only: a list row carries no reactions, because a
    // page of them would be a pass over every reaction in the repository (0081).
    if (selected) {
      const listed = await apiJson<Array<{ content: string }>>(
        c,
        `/repos/${key}/issues/${selected.number}/reactions`,
      );
      if (listed) {
        const counts = { total_count: listed.length } as {
          total_count: number;
          [content: string]: number;
        };
        for (const row of listed) counts[row.content] = (counts[row.content] ?? 0) + 1;
        selected = { ...selected, reactions: counts };
      }
    }

    // The selected record's direct subtasks (0093), its dependencies (0082), the references
    // its text and comments name (0071) and its files (0095) — each one read for this
    // record, because a list row carries none of them.
    if (selected) {
      const subtasks = await apiJson<IssueSummary["subtasks"]>(
        c,
        `/repos/${key}/issues/${selected.number}/subtasks`,
      );
      if (subtasks) selected = { ...selected, subtasks };
    }
    const dependencies = selected
      ? await apiJson<{ blocked_by: DependencyRow[]; blocking: DependencyRow[] }>(
          c,
          `/repos/${key}/issues/${selected.number}/dependencies`,
        )
      : undefined;
    const linked = selected ? await recordLinks(c, key, selected.number) : { links: [] };
    const attachments = selected
      ? await apiJson<AttachmentRow[]>(c, `/repos/${key}/issues/${selected.number}/attachments`)
      : undefined;

    // The pickers set the complete set, so they open with the repository's own lists. A
    // reader who cannot write is offered no picker, and is not charged the two reads.
    const canWrite = options.canWrite === true;
    const labels = canWrite
      ? ((await apiJson<Array<{ name: string; color: string }>>(
          c,
          `/repos/${key}/labels?per_page=100`,
        )) ?? [])
      : [];
    const assignees = canWrite
      ? ((await apiJson<Array<{ login: string }>>(c, `/repos/${key}/assignees?per_page=100`)) ?? [])
      : [];

    return {
      selected,
      comments,
      links: linked.links,
      labels,
      assignees,
      ...(recordFailure ? { recordFailure } : {}),
      ...(commentsFailure ? { commentsFailure } : {}),
      ...(dependencies ? { dependencies } : {}),
      ...(attachments ? { attachments } : {}),
      ...(linked.failure ? { linksFailure: linked.failure } : {}),
    };
  }

  return { readIssuePane };
}

export type IssuePaneRuntime = ReturnType<typeof issuePaneRuntime>;
