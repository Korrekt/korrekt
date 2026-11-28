import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const design = join(import.meta.dir, "..", "docs/contributor/design");
const css = readFileSync(join(design, "framework.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

/** The declarations of the rule whose selector list contains `selector`. */
function rule(selector: string): string {
  const at = css.indexOf(selector);
  expect(at).toBeGreaterThan(-1);
  const open = css.indexOf("{", at);
  return css.slice(open, css.indexOf("}", open));
}

/**
 * A choice row is a control and a label side by side, and the control's size is the row's
 * business. `width` is not: it is what a surrounding field sets on every input it holds, and
 * the product's field adapter writes `.field input { width: 100% }` — a class, an `:not()`
 * and a type, so (0,2,1) against this component's (0,1,1). The Appearance page showed the
 * result: the theme radios grew to the width of the card and every label was squeezed into
 * the one character of column that was left. A wider selector does not fix it, because a tie
 * is decided by source order and the adapter loads after the framework; the size has to stop
 * being a width. That is what these assertions hold. The layout they protect needs a browser,
 * which `bun test` is not.
 */
describe("a choice row keeps its control inside a field", () => {
  test("the control's 18px is a definite flex basis, not an automatic one", () => {
    for (const type of ["radio", "checkbox"]) {
      const block = rule(`.check-row input[type="${type}"]`);
      // `0 0 auto` would resolve against the used `width` and lose to the field again.
      expect(block).toContain("flex: 0 0 18px;");
      expect(block).toContain("width: 18px;");
    }
  });

  test("the rule names the choice types, so a field's bare `input` cannot take it", () => {
    // A rule written for every input in the row is (0,1,1); naming the two types is what
    // keeps the component's say over the control once a field has claimed its width.
    expect(css).not.toContain(".check-row input {");
  });
});
