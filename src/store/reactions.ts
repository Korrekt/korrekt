import type { ReactionContent, ReactionRecord, RepoStore } from "./types";

/**
 * Emoji on an issue, a pull or a comment (0081).
 *
 * One row per person per content per subject, and the row's id says which — so a second
 * click is the same row, and one person may hold a thumbs-up and a heart at once, as on
 * GitHub. The summary is GitHub's `reactions` object, counts only: who reacted is a list
 * the subject's own route answers.
 */
export interface ReactionSummary {
  total_count: number;
  "+1": number;
  "-1": number;
  laugh: number;
  hooray: number;
  confused: number;
  heart: number;
  rocket: number;
  eyes: number;
}

export const EMPTY_REACTIONS: ReactionSummary = {
  total_count: 0,
  "+1": 0,
  "-1": 0,
  laugh: 0,
  hooray: 0,
  confused: 0,
  heart: 0,
  rocket: 0,
  eyes: 0,
};

export function summariseReactions(rows: ReactionRecord[]): ReactionSummary {
  const summary: ReactionSummary = { ...EMPTY_REACTIONS };
  for (const row of rows) {
    summary[row.content] += 1;
    summary.total_count += 1;
  }
  return summary;
}

/**
 * The key a summary is cached under: a comment belongs to its own id, an issue or pull to
 * its number. The kind is in the key because issue and pull numbers share one sequence.
 */
export function reactionGroupKey(
  kind: "issue" | "comment",
  subjectNumber: number,
  commentId?: string,
): string {
  return kind === "comment" ? `comment:${commentId}` : `issue:${subjectNumber}`;
}

export function reactionId(
  kind: "issue" | "comment",
  subjectNumber: number,
  login: string,
  content: ReactionContent,
  commentId?: string,
): string {
  return kind === "comment"
    ? `comment:${commentId}:${login}:${content}`
    : `issue:${subjectNumber}:${login}:${content}`;
}

/** Every reaction on one subject. */
export async function reactionsFor(
  repo: RepoStore,
  kind: "issue" | "comment",
  subjectNumber: number,
  commentId?: string,
): Promise<ReactionRecord[]> {
  const rows = await repo.reactions.list();
  return rows.filter((row) =>
    kind === "comment"
      ? row.subjectKind === "comment" && row.commentId === commentId
      : row.subjectKind === "issue" && row.subjectNumber === subjectNumber,
  );
}

/** Every subject's summary in one pass, for a page that draws many rows. */
export async function reactionSummaries(repo: RepoStore): Promise<Map<string, ReactionSummary>> {
  const grouped = new Map<string, ReactionRecord[]>();
  for (const row of await repo.reactions.list()) {
    const key = reactionGroupKey(row.subjectKind, row.subjectNumber, row.commentId);
    grouped.set(key, [...(grouped.get(key) ?? []), row]);
  }
  const summaries = new Map<string, ReactionSummary>();
  for (const [key, rows] of grouped) summaries.set(key, summariseReactions(rows));
  return summaries;
}
