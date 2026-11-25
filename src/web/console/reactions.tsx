/** GitHub's `reactions` object: a total and one count per content (0081). */
export interface ReactionSummaryJson {
  total_count: number;
  [content: string]: number;
}

export const REACTIONS: Array<{ content: string; glyph: string; label: string }> = [
  { content: "+1", glyph: "👍", label: "Thumbs up" },
  { content: "-1", glyph: "👎", label: "Thumbs down" },
  { content: "laugh", glyph: "😄", label: "Laugh" },
  { content: "hooray", glyph: "🎉", label: "Hooray" },
  { content: "confused", glyph: "😕", label: "Confused" },
  { content: "heart", glyph: "❤️", label: "Heart" },
  { content: "rocket", glyph: "🚀", label: "Rocket" },
  { content: "eyes", glyph: "👀", label: "Eyes" },
];

/**
 * Emoji on one record (0081): a pill per content somebody chose, and one menu that adds
 * or removes the reader's own. One click is one row; a second click on the same content
 * removes it, which is the toggle people expect and what the route does.
 */
export function ReactionStrip(props: {
  summary?: ReactionSummaryJson;
  action: string;
  next: string;
  viewer?: string | null;
}) {
  const chosen = REACTIONS.filter((reaction) => (props.summary?.[reaction.content] ?? 0) > 0);
  return (
    <div class="reactions">
      {chosen.map((reaction) => (
        <span class="pill" title={reaction.label}>
          <span aria-hidden="true">{reaction.glyph}</span>
          <span class="visually-hidden">{reaction.label}</span>
          <span class="num">{props.summary?.[reaction.content] ?? 0}</span>
        </span>
      ))}
      {props.viewer ? (
        <details class="menu reactions__menu">
          <summary class="menu__trigger btn btn--sm btn--quiet" aria-label="Add a reaction">
            <span aria-hidden="true">😊</span>
          </summary>
          <div class="menu__panel">
            {REACTIONS.map((reaction) => (
              <form method="post" action={props.action}>
                <input type="hidden" name="content" value={reaction.content} />
                <input type="hidden" name="next" value={props.next} />
                <button class="menu__item" type="submit">
                  <span aria-hidden="true">{reaction.glyph}</span> {reaction.label}
                  {props.summary?.[reaction.content] ? ` · ${props.summary[reaction.content]}` : ""}
                </button>
              </form>
            ))}
          </div>
        </details>
      ) : null}
    </div>
  );
}
