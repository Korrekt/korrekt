import { highlightLines, languageFromTag } from "./highlight";

/**
 * User-authored Markdown, rendered safely.
 *
 * `Bun.markdown.html` passes raw HTML through. Escaping the input first means
 * no user-supplied tag reaches the output at all; the allowlist regexes below
 * are the second line of defence for links and stray attributes.
 */
export function renderMarkdown(source: string): string {
  // `>` is blockquote syntax, and a tag cannot start without `<`; escaping it
  // would turn every quoted reply into visible `&gt;` text.
  const escaped = source.replace(/&/g, "&amp;").replace(/</g, "&lt;");

  const html = Bun.markdown.html(escaped, {
    tables: true,
    strikethrough: true,
    tasklists: true,
    autolinks: true,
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
  return html
    .replace(
      /<(script|style|iframe|object|embed|form|input|button|textarea|select|option|svg|math)\b[\s\S]*?<\/\1>/gi,
      "",
    )
    .replace(
      /<(script|style|iframe|object|embed|form|input|button|textarea|select|option|svg|math)\b[^>]*>/gi,
      "",
    )
    .replace(/\son\w+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "")
    .replace(
      /(href|src)\s*=\s*(?:"|')\s*(?:javascript|data):[^"']*(?:"|')/gi,
      '$1="#"',
    );
}
