import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const design = join(import.meta.dir, "..", "docs/contributor/design");
const css = readFileSync(join(design, "framework.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

/**
 * A literal pixel is allowed only where a border, hairline, keycap or deliberate overlap is
 * being compensated. Each entry names the declaration it covers and why, so a new literal
 * cannot join the list without a reason (0091).
 */
const EXCEPTIONS = [
  { selector: ".btn--primary", literal: "1px", why: "a 1px control border" },
  { selector: ".stack-avatars .avatar", literal: "-8px", why: "avatars overlap by one step" },
  {
    selector: ".visually-hidden",
    literal: "-1px",
    why: "keeping a clipped element out of flow",
  },
  { selector: ".subtab", literal: "-1px", why: "the 1px hairline the current tab overlaps" },
  { selector: ".md-editor__tools", literal: "1px", why: "the rule between two toolbar controls" },
  { selector: ".key", literal: "1px", why: "a keycap, not a gap" },
];

const DECLARATION = /^\s*(margin|padding|gap)(?:-[a-z]+)?:\s*([^;]+);/;

function selectorAt(lines: string[], index: number): string {
  for (let i = index; i >= 0; i -= 1) {
    const line = lines[i];
    if (line?.includes("{")) return line.trim();
  }
  return "";
}

/** The pixel terms left once the scale's own tokens are removed. */
function pixels(value: string): string[] {
  const remaining = value
    .replace(/var\(--[a-z0-9-]+\)/gi, "")
    .replace(/calc\(|\)/gi, "")
    .replace(/\b(?:0|auto)\b/gi, "");
  return remaining.match(/-?\d+(?:\.\d+)?px/gi) ?? [];
}

describe("the framework's spacing comes from the scale (0059, 0091)", () => {
  test("no margin, padding or gap is a literal pixel outside the named exceptions", () => {
    const lines = css.split("\n");
    const failures: string[] = [];

    lines.forEach((line, index) => {
      const match = DECLARATION.exec(line);
      const value = match?.[2];
      if (!value) return;
      const found = pixels(value);
      if (found.length === 0) return;
      const selector = selectorAt(lines, index);
      const allowed = found.every((px) =>
        EXCEPTIONS.some((entry) => selector.includes(entry.selector) && px === entry.literal),
      );
      if (!allowed) failures.push(`${index + 1}: ${selector} ${line.trim()}`);
    });

    expect(failures).toEqual([]);
  });
});
