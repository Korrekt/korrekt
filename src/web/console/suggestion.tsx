/**
 * A suggested change, drawn under the words that asked for it (0103).
 *
 * The rows are the anchor's own line numbers, so the block reads as "these lines would
 * become this" in the place they would land. It reuses the framework's added diff row
 * rather than inventing a component: a proposal is an addition to the file. The apply
 * control belongs to a writer; a reader sees the proposal and nothing to press.
 */

export interface ThreadSuggestion {
  /** The block's lines joined by `\n`, with no trailing newline. */
  replacement: string;
  /** The anchor's first line, so the rows are numbered where they land (0101). */
  startLine?: number;
  /** Where a writer applies it; absent for a reader, which is the whole difference. */
  apply?: { action: string; next: string };
}

export function SuggestionProposal(props: { suggestion: ThreadSuggestion }) {
  const lines = props.suggestion.replacement ? props.suggestion.replacement.split("\n") : [];
  return (
    <div style="margin-top: var(--s2)">
      {lines.length > 0 ? (
        <div class="diff">
          {lines.map((line, index) => (
            <div class="diffline diffline--add">
              <span />
              <span>{(props.suggestion.startLine ?? 1) + index}</span>
              <code>{line}</code>
            </div>
          ))}
        </div>
      ) : (
        <p class="notice muted">This suggestion removes the lines it names.</p>
      )}
      {props.suggestion.apply ? (
        <form method="post" action={props.suggestion.apply.action} class="form__actions">
          <input type="hidden" name="return_to" value={props.suggestion.apply.next} />
          <button class="btn btn--sm btn--primary" type="submit">
            Apply suggestion
          </button>
        </form>
      ) : null}
    </div>
  );
}
