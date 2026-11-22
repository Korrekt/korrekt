import { describe, expect, test } from "bun:test";

import { highlightLines, languageFor } from "../src/lib/highlight";
import { renderMarkdown } from "../src/lib/markdown";

describe("the code highlighter", () => {
  test("marks keywords, numbers and comments in TypeScript", () => {
    const html = highlightLines("const answer = 42; // yes", "ts")[0]!;
    expect(html).toContain('tok-keyword">const');
    expect(html).toContain('tok-number">42');
    expect(html).toContain('tok-comment">// yes');
  });

  test("escapes code before wrapping it, so a file cannot inject markup", () => {
    const html = highlightLines('const html = "<script>";', "ts")[0]!;
    expect(html).toContain("&lt;script&gt;");
    expect(html).not.toContain("<script>");
  });

  test("marks JSON keys separately from string values", () => {
    const html = highlightLines('{"name": "korrekt"}', "json")[0]!;
    expect(html).toContain('tok-key">"name"');
    expect(html).toContain('tok-string">"korrekt"');
  });

  test("a block comment stays a comment on the next line", () => {
    const html = highlightLines("/* one\ntwo */ const x = 1;", "ts");
    expect(html[0]).toContain('tok-comment">/* one');
    expect(html[1]).toContain('tok-comment">two */');
    expect(html[1]).toContain('tok-keyword">const');
  });

  test("fenced code in Markdown gets the same token colours", () => {
    const html = renderMarkdown("```ts\nconst answer = 42;\n```");
    expect(html).toContain('class="language-ts"');
    expect(html).toContain('tok-keyword">const');
    expect(html).toContain('tok-number">42');
  });

  test("maps the tree's suffixes to languages", () => {
    expect(languageFor("src/main.ts")).toBe("ts");
    expect(languageFor("Cargo.toml")).toBe("plain");
    expect(languageFor("src/lib.rs")).toBe("rust");
    expect(languageFor("package.json")).toBe("json");
    expect(languageFor("README.md")).toBe("markdown");
  });
});
