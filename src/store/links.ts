/**
 * References written in a record's own text (0071).
 *
 * A body that says `#42` or `acme/widgets#42` is making a claim about another record, and
 * the console shows it under Linked. The claim is recorded when the text is written, in the
 * same transaction as the record, so reading it is a lookup — never a scan of every body,
 * which is the cost 0023's search index exists to avoid.
 *
 * The parse is deliberately narrow: a reference is `#` and digits, or `owner/repo` and
 * `#` and digits, standing on its own. Code is stripped first, because a shell comment or a
 * fenced example that happens to contain `#1` is not a link; and a `#` reached through a
 * word, a slash, an `&` or an `=` (a heading, a URL fragment, an HTML entity, a query
 * string) is not one either.
 */

/** One reference as written. `scope` is absent when the text means its own repository. */
export interface BodyReference {
  scope?: string;
  number: number;
  /** `fixes #12`, `closes: #12`, `resolved #12`: the text asks for a close on merge. */
  closes?: true;
}

/**
 * The words GitHub honours before a reference. `close/closed/closes`, `fix/fixed/fixes`
 * and `resolve/resolved/resolves`, case-insensitively, optionally followed by a colon.
 */
const CLOSING_KEYWORD = /(?:^|[^\w])(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\b\s*:?\s*$/i;

/** What may sit between two references a single keyword introduced: `fixes #1, #2 and #3`. */
const LIST_SEPARATOR = /^\s*(?:[,;&-]|\band\b)?\s*$/i;

/**
 * A cap on what one body may record. A pathological body — a pasted log with a thousand
 * `#1`s — must not turn one write into an unbounded batch, and a pane cannot show more
 * than this usefully.
 */
export const MAX_REFERENCES_PER_BODY = 50;

/**
 * One pass, so references come back in the order they were written. The `owner/repo` form
 * is tried first at each position: a bare `#42` inside `acme/widgets#42` is the same link.
 */
function referencePattern(): RegExp {
  return /(?<![\w&/=.])(?:([A-Za-z0-9][A-Za-z0-9_.-]*\/[A-Za-z0-9][A-Za-z0-9_.-]*)#(\d{1,10})|#(\d{1,10}))\b/g;
}

/**
 * A fenced block or an inline span is code, not prose. Replacing it with a space keeps the
 * surrounding text's boundaries intact, so `see #4` beside a code span still parses.
 */
function withoutCode(body: string): string {
  return body
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/~~~[\s\S]*?~~~/g, " ")
    .replace(/`[^`\n]*`/g, " ");
}

/** Every reference in a body, in the order written, without repeats and without `#0`. */
export function findReferences(body: string): BodyReference[] {
  if (!body) return [];
  const text = withoutCode(body);
  const seen = new Set<string>();
  const found: BodyReference[] = [];

  let previousEnd = 0;
  let previousCloses: boolean = false;
  for (const match of text.matchAll(referencePattern())) {
    const scope = match[1];
    const number = Number(match[2] ?? match[3]);
    const start = match.index ?? 0;
    if (!Number.isSafeInteger(number) || number <= 0) {
      previousEnd = start + match[0].length;
      continue;
    }
    const before = text.slice(previousEnd, start);
    const closes: boolean =
      CLOSING_KEYWORD.test(before) || (previousCloses && LIST_SEPARATOR.test(before));
    previousEnd = start + match[0].length;
    previousCloses = closes;
    const key = `${(scope ?? "").toLowerCase()}#${number}`;
    if (seen.has(key)) continue;
    seen.add(key);
    found.push({
      ...(scope === undefined ? {} : { scope }),
      number,
      ...(closes ? { closes: true as const } : {}),
    });
  }

  return found.slice(0, MAX_REFERENCES_PER_BODY);
}
