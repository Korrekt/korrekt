import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { BOARD_SCRIPT } from "../../src/web/console/board-script";
import { CONSOLE_SPLIT_SCRIPT } from "../../src/web/console/console-script";
import { BOARD_COLUMNS } from "../../src/web/console/board-data";
import { fixture } from "./fixture";

/**
 * The board's six comfort-and-state promises (0114): a hue per stage, a column that folds,
 * a drop the pointer can see, a record that says it is loading, a split the reader sizes,
 * and a scrollbar that belongs. The behaviour is client-side, so what is asserted here is
 * the markup and the script that carry it — plus the mock, which must draw what ships.
 */

const design = join(import.meta.dir, "..", "..", "docs/contributor/design");

async function wall(path: string) {
  const { web, signedIn } = fixture({
    issues: [
      {
        number: 1,
        title: "Untriaged thing",
        state: "open",
        user: { login: "octocat" },
        labels: [],
        assignees: [],
        milestone: null,
        comments: 0,
      },
      {
        number: 2,
        title: "Chosen work",
        state: "open",
        status: "todo",
        user: { login: "octocat" },
        labels: [],
        assignees: [],
        milestone: null,
        comments: 0,
      },
    ],
  });
  const cookie = await signedIn();
  const response = await web.request(path, { headers: { cookie } });
  return await response.text();
}

/** One column's opening tag, so a column's own state can be read without its neighbours'. */
function opening(html: string, id: string): string {
  const at = html.indexOf(`data-board-column="${id}"`);
  if (at < 0) return "";
  const start = html.lastIndexOf("<section", at);
  const end = html.indexOf(">", at);
  return start < 0 || end < 0 ? "" : html.slice(start, end + 1);
}

describe("the board's columns (0114)", () => {
  test("all seven carry their stage id and the fold they start in", async () => {
    const html = await wall("/acme/widgets/issues?view=board");
    for (const column of BOARD_COLUMNS) {
      const tag = opening(html, column.id);
      expect(tag).toContain(`data-board-column="${column.id}"`);
      // A stage owns its hue through this id, so the id is load-bearing, not decoration.
      expect(tag).toContain("data-board-default");
    }
    // An empty column is a head and nothing else, so it starts folded…
    expect(opening(html, "maybe")).toContain('data-board-default="open"');
    for (const id of ["not_now", "in_progress", "on_hold", "in_review"]) {
      expect(opening(html, id)).toContain('data-board-default="closed"');
      expect(opening(html, id)).toContain('data-board-empty="true"');
    }
    // …and a column with cards never does: only the reader closes one of those.
    expect(opening(html, "todo")).toContain('data-board-default="open"');
    expect(opening(html, "todo")).not.toContain("data-board-empty");
  });

  test("the toggle is a button that arrives open, so a scriptless board is the old board", async () => {
    const html = await wall("/acme/widgets/issues?view=board");
    expect(html).toContain('<button class="board__toggle" type="button" aria-expanded="true"');
    // The hue is a custom property on the column, set from the stylesheet by the same id.
    const css = readFileSync(join(design, "framework.css"), "utf8");
    const hues = new Set<string>();
    for (const column of BOARD_COLUMNS) {
      const rule = css.slice(
        css.indexOf(`.board__column[data-board-column="${column.id}"]`),
        css.indexOf("}", css.indexOf(`.board__column[data-board-column="${column.id}"]`)),
      );
      const hue = rule.match(/--stage: (var\(--stage-[a-z-]+\))/)?.[1] ?? "";
      expect(hue).not.toBe("");
      hues.add(hue);
    }
    // Seven stages, seven hues: a repeated one would say two columns are the same decision.
    expect(hues.size).toBe(7);
    // The card carries it, and both themes say what it is.
    const card = css.slice(css.indexOf(".board__card {\n  border-left"), css.length);
    expect(card.slice(0, 400)).toContain("border-left: 3px solid var(--stage");
    expect(css).toMatch(/\[data-theme="dusk"\][\s\S]*--stage-todo:/);
  });
});

describe("the board's script (0114)", () => {
  test("it draws the drop target, the pending card and the reader's fold", () => {
    for (const wiring of [
      "board__column--over",
      "board__column--refused",
      "board__drop",
      "placeLine",
      "data-board-default",
      "board__card--pending",
      'setAttribute("aria-busy"',
      "korrekt-board-fold",
      "data-board-script",
    ]) {
      expect(BOARD_SCRIPT).toContain(wiring);
    }
  });

  test("it declares the state it closes over", () => {
    // A string-built script has no compiler: an undeclared variable is a drag that throws
    // on the first move and a board that looks broken for no reason anyone can see.
    for (const declaration of [
      "var dragged = null;",
      "var moving = false;",
      "var dropLine = null;",
    ]) {
      expect(BOARD_SCRIPT).toContain(declaration);
    }
  });

  test("the console's splits are a separator with a value, a pointer drag and a key", () => {
    for (const wiring of [
      "data-console-splits",
      "setPointerCapture",
      '"--" + name + "-w"',
      "aria-valuenow",
      "dblclick",
      "ArrowLeft",
      "korrekt-console-widths",
    ]) {
      expect(CONSOLE_SPLIT_SCRIPT).toContain(wiring);
    }
  });

  test("the console draws the handles and the pane's skeleton it will need", async () => {
    const html = await wall("/acme/widgets/issues?view=board");
    expect(html).toContain('role="separator"');
    expect(html).toContain('aria-orientation="vertical"');
    expect(html).toContain('data-console-split="rail"');
    expect(html).toContain('data-console-split="side"');
    expect(html).toMatch(/aria-valuemin="\d+" aria-valuemax="\d+" aria-valuenow="\d+"/);
    // Hidden until the board's script says the read started.
    expect(html).toMatch(/class="record-skeleton" data-record-skeleton="true" hidden=""/);
    // The wall is read-only here, and the script is still drawn: folding and the skeleton
    // are comfort, not writes.
    expect(html).toContain("korrekt-board-fold");
  });
});

describe("the mock and the product agree on the new classes (0114)", () => {
  test("the board's drawing has every class the product emits", async () => {
    const mock = readFileSync(join(design, "mocks/board.html"), "utf8");
    const html = await wall("/acme/widgets/issues?view=board");
    for (const name of [
      "board__toggle",
      "board__name",
      "board__chev",
      "board__column--collapsed",
      "board__column--over",
      "board__column--refused",
      "board__drop",
      "board__card--pending",
      "record-skeleton",
      "console-split",
    ]) {
      const drawn =
        mock.includes(name) ||
        readFileSync(join(design, "mocks/console-views.html"), "utf8").includes(name);
      expect({ name, drawn }).toEqual({ name, drawn: true });
    }
    // The classes the product writes and the mock draws are the same ones the stylesheet
    // names, so a rename cannot land in one of the three.
    const css = readFileSync(join(design, "framework.css"), "utf8");
    for (const name of ["board__toggle", "board__drop", "record-skeleton", "console-split"]) {
      expect(css).toContain(`.${name}`);
    }
    expect(html).toContain("board__toggle");
  });
});
