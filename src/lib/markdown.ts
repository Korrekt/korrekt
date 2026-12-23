import { highlightLines, languageFromTag } from "./highlight";

/**
 * User-authored Markdown, rendered safely.
 *
 * `Bun.markdown.html` passes raw HTML through, so the parser is told there is none:
 * `noHtmlBlocks` and `noHtmlSpans` make the renderer treat a tag written in the source
 * as text and escape it. Escaping the source first did that too, and then the renderer
 * escaped the code it had been handed a second time, so `<` in a code span or fence
 * displayed as `&lt;`. The renderer's own escaping is the only escaping. What is left
 * to defend is the URL a link or image carries, which is why the scheme is checked below.
 *
 * Nothing here strips attributes by pattern. An `on…=` regex cannot tell text from
 * markup, and it matched inside an attribute the renderer had just closed: deleting
 * `onx=1"` took the closing quote with it and the next image's URL became markup.
 */
export function renderMarkdown(source: string): string {
  const html = Bun.markdown.html(source, {
    tables: true,
    strikethrough: true,
    tasklists: true,
    autolinks: true,
    // Raw HTML in the source is text, written out escaped. Without these the renderer
    // passes a user's tag through as an element.
    noHtmlBlocks: true,
    noHtmlSpans: true,
  });

  return highlightFences(sanitize(html));
}

/** Fenced blocks get the same code colours as the file pane. The fence body is
 * HTML-escaped by the Markdown renderer, so decode it once, highlight it, and let the
 * highlighter escape the text again. */
function highlightFences(html: string): string {
  return html.replace(
    /<pre><code(?: class="language-([^"]*)")?>([\s\S]*?)<\/code><\/pre>/g,
    (whole, tag: string | undefined, body: string) => {
      const highlighted = highlightLines(decodeEntities(body), languageFromTag(tag)).join("\n");
      return `<pre><code${tag ? ` class="language-${tag}"` : ""}>${highlighted}</code></pre>`;
    },
  );
}

function decodeEntities(value: string): string {
  return value
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&");
}

function sanitize(html: string): string {
  return (
    html
      .replace(
        /<(script|style|iframe|object|embed|form|input|button|textarea|select|option|svg|math)\b[\s\S]*?<\/\1>/gi,
        "",
      )
      .replace(
        /<(script|style|iframe|object|embed|form|input|button|textarea|select|option|svg|math)\b[^>]*>/gi,
        "",
      )
      // Only the double-quoted attributes the renderer writes itself: a looser match also
      // found `src='data:x'` inside an image's description, and the replacement's own quotes
      // ended the attribute early so the rest of the text became markup.
      .replace(/ (href|src)="\s*(?:javascript|data):[^"]*"/gi, ' $1="#"')
  );
}
