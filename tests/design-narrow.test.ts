import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const design = join(import.meta.dir, "..", "docs/contributor/design");
const read = (path: string): string => readFileSync(join(design, path), "utf8");

/**
 * The narrow console is a contract like any other: the mocks, the stylesheet and the
 * catalogue have to name the same three pieces, or the next pass fixes one and not the
 * others. The rules themselves are reasoned about in STATUS.md and checked by eye in
 * QA.md; these assertions are about the names and their order.
 */
describe("the narrow console contract", () => {
  test("the console mocks draw the parts the narrow rules hide", () => {
    for (const mock of ["mocks/console-issues.html", "mocks/console-pulls.html"]) {
      const markup = read(mock);
      expect(markup).toContain("crow-byline");
      expect(markup).toContain("console-bar__repo");
      expect(markup).toContain("console-foot__extra");
    }
  });

  test("the framework defines those classes, and defines them after what they override", () => {
    const css = read("framework.css");
    for (const name of [".console-bar__repo", ".crow-byline", ".console-foot__extra"]) {
      expect(css).toContain(name);
    }
    // A media query adds no specificity, so a narrow rule written above the component it
    // changes loses to it. The pass that found the clipping also found one such rule.
    expect(css.lastIndexOf("@media (max-width: 640px)")).toBeGreaterThan(
      css.indexOf(".console-bar {"),
    );
  });

  test("the catalogue demonstrates the bar and the footer at a phone's width", () => {
    const markup = read("mocks/components.html");
    expect(markup).toContain("spec-phone");
    expect(markup).toContain("console-bar__repo");
    expect(markup).toContain("console-foot__extra");
    expect(markup).toContain("crow-byline");
  });
});
