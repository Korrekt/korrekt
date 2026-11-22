/**
 * A pane that has nothing to show — because its read failed, or because there is nothing
 * there yet.
 *
 * The design contract is per pane, not per page: "Empty, loading and error states exist
 * per pane, so a failing pane never blanks the page" (`docs/contributor/design/README.md`,
 * Accessibility). On a console the three panes are read separately, so one unreadable
 * endpoint must cost one pane, not the page.
 */

/**
 * What the API said about a failed read, when it said anything.
 *
 * This is carried, never invented: the route only builds one from an answer it received,
 * and only for a 5xx. A 4xx is a different fact (the record is not there, or not yours)
 * and keeps its own meaning where the route decides it.
 */
export interface PaneFailure {
  message?: string;
}

/**
 * One pane's state, in the framework's `.empty` box: the fact in ink, the detail in the
 * framework's muted text (`.empty` owns that colour, so no new token is introduced), and
 * one small action.
 *
 * `retry` is the page's own address. It is passed in rather than rebuilt because a retry
 * must re-request the read that failed — a URL reconstructed from parts can differ from
 * what the reader asked for, and then "try again" fetches something else.
 */
export function PaneState(props: {
  /** The fact, in the pane's own words: "The records could not be read." */
  what: string;
  /** The API's message when it gave one, or what the reader can do instead. */
  failure?: PaneFailure;
  hint?: string;
  /** Present makes this an error state; absent, a plain empty one. */
  retry?: string;
}) {
  const detail = props.failure?.message?.trim() || props.hint;
  return (
    // The inset is inline because it depends on which pane is speaking: the framework's
    // panes own their padding and two of the three have none on the sides. A token, not a
    // colour, so nothing here can drift from the framework.
    <div class="empty" style="margin: var(--s3)">
      <strong>{props.what}</strong>
      {detail ? <span>{detail}</span> : null}
      {props.retry ? (
        <a class="btn btn--sm" href={props.retry}>
          Try again
        </a>
      ) : null}
    </div>
  );
}
