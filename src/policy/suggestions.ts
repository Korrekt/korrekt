/**
 * A suggested change (0103): the ```suggestion fence GitHub and GitLab both read.
 *
 * Reading is pure and separate from applying, because the console draws a proposal on
 * every reader's page while only a writer can apply it, and because the format is the
 * same one two other forges already speak — the fence, not a Korrekt-shaped field.
 */

export interface Suggestion {
  /** The comment's own words with the fenced block removed: what the console draws first. */
  body: string;
  /** The proposed lines, joined by `\n`, with no trailing newline. */
  replacement: string;
  /** The first line the proposal replaces: the comment's range start, or its line (0101). */
  startLine?: number;
  /** The last line the proposal replaces: the comment's `line`. */
  endLine?: number;
}

/** A fence opens a block: up to three spaces, three or more backticks, then an info string. */
const OPEN = /^( {0,3})(`{3,})([^`]*)$/;

/** A fence closes it: the same character, at least as many, and nothing else on the line. */
function closes(line: string, fence: number): boolean {
  const match = /^ {0,3}(`{3,})[ \t]*$/.exec(line);
  return match !== null && (match[1]?.length ?? 0) >= fence;
}

/**
 * A block's lines, with the opening fence's indentation removed the way Markdown does it.
 *
 * Every byte matters in the text being proposed, so the indent a list item put around the
 * fence must not become part of the code the writer applies.
 */
function content(lines: readonly string[], open: number, close: number, indent: number): string[] {
  return lines.slice(open + 1, close).map((line) => {
    let strip = 0;
    while (strip < indent && line[strip] === " ") strip++;
    return line.slice(strip);
  });
}

/**
 * The comment's words, with every `suggestion` block taken out and the gap collapsed.
 *
 * Every block, not only the one that wins: a body may propose one change, and printing a
 * second proposal as prose beside the first would show a reader two edits and apply one.
 */
function words(lines: readonly string[], blocks: ReadonlyArray<[number, number]>): string {
  const kept = lines.filter(
    (_line, index) => !blocks.some(([open, close]) => index >= open && index <= close),
  );
  return kept
    .join("\n")
    .replace(/^\n+/, "")
    .replace(/\n+$/, "")
    .replace(/\n{3,}/g, "\n\n");
}

/**
 * The suggestion a comment carries, or `undefined`.
 *
 * A body may carry one suggestion: the first fenced block whose info string is exactly
 * `suggestion`. The first wins rather than the last, so editing a comment cannot silently
 * turn a proposal somebody already read into a different one. A fence that never closes
 * proposes nothing — a half-written block is somebody still typing, not an edit — and a
 * `suggestion` block nested inside another fence is text about a suggestion, not one.
 * A comment with no line has nowhere to put an edit and carries none (0101, 0103).
 */
export function suggestionOf(comment: {
  body: string;
  line?: number;
  startLine?: number;
}): Suggestion | undefined {
  if (comment.line === undefined) return undefined;

  // CRLF bodies arrive from clients that write Windows line endings; the fence is a line
  // structure, and the `\r` is transport rather than content.
  const lines = comment.body
    .split("\n")
    .map((line) => (line.endsWith("\r") ? line.slice(0, -1) : line));

  const blocks: Array<[number, number]> = [];
  let first: { open: number; close: number; indent: number } | undefined;
  for (let index = 0; index < lines.length; index++) {
    const open = OPEN.exec(lines[index] ?? "");
    if (!open) continue;
    const fence = open[2]?.length ?? 0;

    let close = index + 1;
    while (close < lines.length && !closes(lines[close] ?? "", fence)) close++;
    if (close >= lines.length) return undefined;

    if ((open[3] ?? "").trim() === "suggestion") {
      blocks.push([index, close]);
      first ??= { open: index, close, indent: open[1]?.length ?? 0 };
    }
    // Step past the block whole, so a `suggestion` line inside another fence is never
    // mistaken for the fence that matters.
    index = close;
  }
  if (!first) return undefined;

  return {
    body: words(lines, blocks),
    replacement: content(lines, first.open, first.close, first.indent).join("\n"),
    startLine: comment.startLine ?? comment.line,
    endLine: comment.line,
  };
}
