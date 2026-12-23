import { describe, expect, test } from "bun:test";

import { renderMarkdown } from "../src/lib/markdown";

/**
 * What the `Markdown` component injects is whatever this returns, so these are the cases
 * that decide whether a comment body or a README can run script on the page.
 *
 * The result is read back through an HTML parser rather than matched as a string: what
 * decides whether a page is safe is which elements and attributes a browser builds from
 * it, and text that merely spells `onerror=` in a paragraph builds nothing.
 */

/** Every element a browser would build from this markup, as its tag and attribute names. */
async function elements(html: string): Promise<{ tag: string; attributes: string[] }[]> {
  const found: { tag: string; attributes: string[] }[] = [];
  await new HTMLRewriter()
    .on("*", {
      element(el) {
        found.push({
          tag: el.tagName.toLowerCase(),
          attributes: [...el.attributes].map(([name]) => name.toLowerCase()),
        });
      },
    })
    .transform(new Response(html))
    .text();
  return found;
}

/** The attributes an element actually carries that a browser would act on as script. */
async function handlers(html: string): Promise<string[]> {
  return (await elements(html))
    .flatMap((el) => el.attributes)
    .filter((name) => name.startsWith("on"));
}

describe("user markdown cannot become markup", () => {
  test("a tag written in the source is text, not an element", async () => {
    const html = renderMarkdown("<script>alert(1)</script>");
    expect(html).not.toContain("<script");
    expect(html).toContain("&lt;script&gt;");
    expect((await elements(html)).map((el) => el.tag)).not.toContain("script");
  });

  test("an image tag with an event handler does not survive as an element", async () => {
    const html = renderMarkdown("<img src=x onerror=alert(1)>");
    expect((await elements(html)).map((el) => el.tag)).not.toContain("img");
  });

  test("an event handler cannot be built out of the next image's URL", async () => {
    // The attack was `![t onx=1](…) ![b](…/onerror=…//)`: an `on…=` regex matched inside
    // the first image's alt attribute, ate its closing quote, and the second image's URL
    // was parsed as attributes on the element, `onerror=` among them.
    const html = renderMarkdown("![t onx=1](http://x.invalid/) ![b](http://y.invalid/onerror=…//)");
    expect(await handlers(html)).toEqual([]);
    expect(await elements(html)).toEqual([
      { tag: "p", attributes: [] },
      { tag: "img", attributes: ["src", "alt"] },
      { tag: "img", attributes: ["src", "alt"] },
    ]);
  });

  test("a single-quoted data: in an image description cannot become an attribute", async () => {
    // The scheme filter must only see the double-quoted `src`/`href` the renderer wrote:
    // matching `src='data:x'` inside the alt attribute and rewriting it closed the
    // attribute early, and `onerror=` became an attribute of a real `<img>`.
    const html = renderMarkdown("![t src='data:x' onerror=… y](http://x.invalid/)");
    expect(await handlers(html)).toEqual([]);
    expect(await elements(html)).toEqual([
      { tag: "p", attributes: [] },
      { tag: "img", attributes: ["src", "alt"] },
    ]);
    expect(renderMarkdown("write src='data:x' here")).toContain("write src='data:x' here");
  });

  test("the same value in a link title cannot become an attribute either", async () => {
    const html = renderMarkdown("[t](http://x.invalid/ \"a src='data:x' onmouseover=alert(1)\")");
    expect(await handlers(html)).toEqual([]);
    expect(await elements(html)).toEqual([
      { tag: "p", attributes: [] },
      { tag: "a", attributes: ["href", "title"] },
    ]);
  });

  test("an on…= in ordinary prose is left where it was written", () => {
    expect(renderMarkdown("set onclick=go() in the config")).toContain(
      "set onclick=go() in the config",
    );
  });

  test("a javascript: link or image is defused", () => {
    expect(renderMarkdown("[a](javascript:alert(1))")).toContain('href="#"');
    expect(renderMarkdown("![x](javascript:alert(1))")).toContain('src="#"');
  });

  test("a quote in the link target cannot close the attribute", async () => {
    expect(await handlers(renderMarkdown('[a](https://x.test/" onmouseover=alert(1))'))).toEqual(
      [],
    );
  });

  test("a code fence keeps its contents escaped", async () => {
    const html = renderMarkdown("```html\n<img src=x onerror=alert(1)>\n```");
    expect((await elements(html)).map((el) => el.tag)).not.toContain("img");
    expect(html).toContain("<code");
  });
});

describe("code is escaped once, not twice", () => {
  // Escaping the source before handing it to the renderer meant a `<` in code came out
  // as `&amp;lt;`, so a reader saw `&lt;` instead of the character that was written.
  test("a `<` in a code span arrives as one entity", () => {
    const html = renderMarkdown("a `<` b");
    expect(html).toContain("a <code>&lt;</code> b");
    expect(html).not.toContain("&amp;lt;");
  });

  test("`<`, `>`, and `&` in a fence arrive as one entity each", () => {
    const html = renderMarkdown("```\n<x> & y\n```");
    expect(html).toContain("&lt;x&gt; &amp; y");
    expect(html).not.toContain("&amp;lt;");
    expect(html).not.toContain("&amp;amp;");
  });

  test("a highlighted fence keeps its operators as text", () => {
    const html = renderMarkdown("```ts\nconst ok = a < b && b > c;\n```");
    expect(html).toContain("&lt;");
    expect(html).toContain("&amp;&amp;");
    expect(html).not.toContain("&amp;lt;");
  });

  test("an entity written in a code span is shown as the text it is", () => {
    const html = renderMarkdown("a `&amp;` b");
    expect(html).toContain("<code>&amp;amp;</code>");
    expect(html).not.toContain("&amp;amp;amp;");
  });

  test("a `<` in prose is escaped once", () => {
    const html = renderMarkdown("a < b and c & d");
    expect(html).toContain("a &lt; b and c &amp; d");
    expect(html).not.toContain("&amp;lt;");
  });
});
