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
 * Emoji on one record (0081, 0089): one chip per content, each with its count, so the
 * whole vocabulary is visible without opening anything. One click is one row; a second
 * click on the same content removes it, which is the toggle people expect and what the
 * route does. A signed-out reader sees the same counts with nothing to press.
 */
export function ReactionStrip(props: {
  summary?: ReactionSummaryJson;
  action: string;
  next: string;
  viewer?: string | null;
}) {
  return (
    <div class="reactions">
      {REACTIONS.map((reaction) => {
        const count = props.summary?.[reaction.content] ?? 0;
        return props.viewer ? (
          <form method="post" action={props.action}>
            <input type="hidden" name="content" value={reaction.content} />
            <input type="hidden" name="return_to" value={props.next} />
            <button class="pill reaction" type="submit" title={reaction.label}>
              <span aria-hidden="true">{reaction.glyph}</span>
              <span class="num">{count}</span>
              <span class="visually-hidden">{reaction.label}</span>
            </button>
          </form>
        ) : (
          <span class="pill reaction" title={`${reaction.label}: ${count}`}>
            <span aria-hidden="true">{reaction.glyph}</span>
            <span class="num">{count}</span>
            <span class="visually-hidden">{reaction.label}</span>
          </span>
        );
      })}
    </div>
  );
}
