import { renderMarkdown } from "../../lib/markdown";
import type { Child } from "hono/jsx";

export function Markdown(props: { source: string; demote?: boolean }) {
  const html = renderMarkdown(props.source);
  return (
    <div
      class="markdown-body"
      // A README sits under a page heading; its own `#` must not become a second h1
      // beside the repository's name.
      //
      // Safe to inject: `renderMarkdown` runs the parser with raw HTML off
      // (`noHtmlBlocks`, `noHtmlSpans`), so a tag in the source is text and the only
      // markup this can carry is what the Markdown renderer and the code highlighter
      // wrote themselves. `tests/markdown-safety.test.ts` holds that.
      dangerouslySetInnerHTML={{ __html: props.demote ? shiftHeadings(html) : html }}
    />
  );
}

/** Move every heading in rendered user Markdown down one level, leaving h6 alone. */
function shiftHeadings(html: string): string {
  return html.replace(
    /<(\/?)(h[1-5])\b/g,
    (_match, close: string, tag: string) => `<${close}h${Number(tag.slice(1)) + 1}`,
  );
}

export function Empty(props: { children: Child }) {
  return <div class="empty">{props.children}</div>;
}

/**
 * Whether a blob is text: valid UTF-8 with no NUL byte.
 *
 * One answer, asked in one place. The file view and the editor must agree — text the
 * editor opens is text the viewer may number and highlight — and a blob decoded as text
 * and written back would have had every byte it could not read replaced with U+FFFD. A NUL
 * is a binary file's own way of saying it is not a document, even when its bytes happen to
 * decode, which is why it is checked before the decode rather than trusted afterward.
 */
export function isTextBlob(bytes: Uint8Array): boolean {
  if (bytes.includes(0)) return false;
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return true;
  } catch {
    return false;
  }
}
