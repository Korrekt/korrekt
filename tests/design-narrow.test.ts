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

describe("the console rail's disclosure", () => {
  test("both thread mocks place the desk rail, then the strip under the bar", () => {
    for (const mock of ["mocks/console-issues.html", "mocks/console-pulls.html"]) {
      const markup = read(mock);
      const checkbox = markup.indexOf('id="console-filters"');
      const desk = markup.indexOf('<aside class="console-rail">');
      const label = markup.indexOf('for="console-filters"');
      // The state is a sibling of the desk rail; the label can live in the bar because
      // `for` names the checkbox by id.
      expect(checkbox).toBeGreaterThan(-1);
      expect(checkbox).toBeLessThan(desk);
      expect(label).toBeGreaterThan(desk);
      // The narrow strip is the same content inside the records column, after the bar and
      // before the tabs: that is what makes it open below the control.
      const main = markup.indexOf('class="console-main"');
      const bar = markup.indexOf('class="console-bar"');
      const strip = markup.indexOf("console-rail console-rail--strip");
      const tabs = markup.indexOf('class="console-tabs"');
      expect(main).toBeGreaterThan(-1);
      expect(main).toBeLessThan(bar);
      expect(bar).toBeLessThan(strip);
      expect(strip).toBeLessThan(tabs);
      expect(markup).toContain('class="filter-toggle"');
      expect(markup).toContain("filter-toggle__closed");
      expect(markup).toContain("filter-toggle__open");
    }
  });

  test("the control is hidden above 1180 and the rail appears when it is checked", () => {
    const css = read("framework.css");
    // One control, shared with the filter desk: not drawn until a layout asks for it.
    const toggle = css.indexOf(".filter-toggle {");
    const toggleBase = css.slice(toggle, css.indexOf("@media (max-width: 900px)", toggle));
    expect(toggleBase).toContain("display: none;");

    const filters = css.indexOf(".console--thread > .console-filters {");
    expect(filters).toBeGreaterThan(-1);
    const narrow = css.slice(
      css.indexOf("@media (max-width: 1180px)", filters),
      css.indexOf("@media (max-width: 900px)", filters),
    );
    // Shown only inside the breakpoint, on a bar that is otherwise unchanged.
    expect(narrow).toContain(".console--thread .console-bar > .filter-toggle");
    expect(narrow).toContain("display: inline-flex;");
    // The strip is inside the checked box's following sibling, so no `:has` is needed.
    expect(narrow).toContain(
      ".console--thread > .console-filters:checked ~ .console-main .console-rail--strip",
    );
    // Capped, with groups that wrap rather than stacking as columns: the cap must not
    // turn the strip into a second vertical scroller beside its horizontal one.
    expect(narrow).toContain("max-height: 7rem;");
    expect(narrow).toContain("overflow: auto;");
    expect(narrow).toContain("flex-wrap: wrap;");
    expect(narrow).toContain("max-width: 16rem;");
    // A group too long for 16rem widens instead of growing a fourth row under the cap.
    expect(narrow).toContain("max-width: 36rem;");
    expect(narrow).toContain("nth-of-type(7)");
    expect(narrow).toContain("flex-basis: 100%;");
    // The strip is inside the records column, below the bar; the record pane keeps the
    // full height of the one content row rather than being shortened by the filters.
    expect(narrow).toContain("grid-template-rows: minmax(0, 1fr) 26px;");
    expect(narrow).not.toContain("grid-row: 1 / 3;");
    expect(narrow).toContain(".console--thread > .console-rail {");
    expect(narrow).toContain("display: none;");
  });

  test("the bar wraps by its column, and the label never breaks", () => {
    const css = read("framework.css");
    const bar = css.indexOf(".console-bar {");
    const barBase = css.slice(bar, css.indexOf(".console-bar h1", bar));
    // No media query: a 500px column at a 1000px window would never see one.
    expect(barBase).toContain("flex-wrap: wrap;");
    expect(barBase).toContain("height: auto;");
    expect(barBase).toContain("min-height: 48px;");
    expect(barBase).toContain("row-gap: var(--s2);");
    const toggle = css.indexOf(".filter-toggle {");
    expect(css.slice(toggle, css.indexOf("}", toggle))).toContain("white-space: nowrap;");
  });
});

describe("a desk's facts on a narrow screen", () => {
  test("they collapse with a third column, and return when the desk is one column", () => {
    const css = read("framework.css");
    const hide = css.indexOf(".desk > .desk__facts");
    expect(hide).toBeGreaterThan(-1);
    expect(css.slice(hide, hide + 80)).toContain("display: none");

    // `.desk--two` is one column at 1180, so its facts follow the content there; the rule
    // is after the collapse so it wins at the same specificity.
    const twoColumn = css.indexOf(".desk--two > .desk__facts");
    expect(twoColumn).toBeGreaterThan(hide);
    expect(css.slice(twoColumn, twoColumn + 80)).toContain("display: grid");

    // A desk that keeps its rail until 900 gets them back in the one-column block.
    const nineHundred = css.indexOf("@media (max-width: 900px)", twoColumn);
    const block = css.slice(nineHundred, nineHundred + 700);
    expect(block).toContain(".desk > .desk__facts");
    expect(block).toContain("display: grid");
  });
});
