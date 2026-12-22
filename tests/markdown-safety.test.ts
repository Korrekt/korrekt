import { describe, expect, test } from "bun:test";

import { renderMarkdown } from "../src/lib/markdown";

/**
 * What the `Markdown` component injects is whatever this returns, so these are the cases
 * that decide whether a comment body or a README can run script on the page.
 */
describe("user markdown cannot become markup", () => {
  test("a tag written in the source is text, not an element", () => {
    const html = renderMarkdown("<script>alert(1)</script>");
    expect(html).not.toContain("<script");
    expect(html).toContain("&lt;script&gt;");
  });

  test("an image tag with an event handler does not survive as an element", () => {
    const html = renderMarkdown("<img src=x onerror=alert(1)>");
    expect(html).not.toMatch(/<img[^>]*>/i);
    expect(html).not.toContain("onerror=");
  });

  test("a javascript: link or image is defused", () => {
    expect(renderMarkdown("[a](javascript:alert(1))")).toContain('href="#"');
    expect(renderMarkdown("![x](javascript:alert(1))")).toContain('src="#"');
  });

  test("a quote in the link target cannot close the attribute", () => {
    const html = renderMarkdown('[a](https://x.test/" onmouseover=alert(1))');
    expect(html).not.toMatch(/<a[^>]*onmouseover/i);
  });

  test("a code fence keeps its contents escaped", () => {
    const html = renderMarkdown("```html\n<img src=x onerror=alert(1)>\n```");
    expect(html).not.toMatch(/<img[^>]*>/i);
    expect(html).toContain("<code");
  });
});
