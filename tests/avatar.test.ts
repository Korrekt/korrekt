import { describe, expect, test } from "bun:test";

import { generatedAvatar } from "../src/web/avatar";

/** Every colour the document actually paints with. */
function colours(svg: string): Set<string> {
  const found = new Set<string>();
  for (const match of svg.matchAll(/(?:fill|stroke)="([^"]+)"/g)) {
    const value = match[1]!;
    if (value !== "none") found.add(value);
  }
  return found;
}

describe("generated avatars", () => {
  test("the same login always gives the same picture", () => {
    expect(generatedAvatar("octocat")).toBe(generatedAvatar("octocat"));
  });

  test("case is not a different person", () => {
    expect(generatedAvatar("OctoCat")).toBe(generatedAvatar("octocat"));
  });

  test("neighbouring logins do not collide", () => {
    const seen = new Set<string>();
    const logins = ["a", "b", "c", "aa", "ab", "octocat", "hubot", "hubot2", "grace"];
    for (const login of logins) seen.add(generatedAvatar(login));
    expect(seen.size).toBe(logins.length);
  });

  test("two flat colours and no gradient", () => {
    for (const login of ["octocat", "hubot", "grace", "korrekt"]) {
      const svg = generatedAvatar(login);
      expect(colours(svg).size).toBeLessThanOrEqual(2);
      expect(svg).not.toMatch(/gradient|url\(/i);
    }
  });

  test("the field is a mirrored 7x7 of full cells", () => {
    const svg = generatedAvatar("octocat");
    const rects = [...svg.matchAll(/<rect x="([\d.]+)" y="([\d.]+)" width="([\d.]+)" height="([\d.]+)"/g)];
    // One background rect plus at least a handful of cells.
    expect(rects.length).toBeGreaterThan(4);
    const cell = 100 / 7;
    for (const [, x, y, w, h] of rects.slice(1)) {
      // Every cell sits on the grid and is exactly one cell wide and tall.
      expect(Number(w)).toBeCloseTo(cell, 1);
      expect(Number(h)).toBeCloseTo(cell, 1);
      expect(Math.abs(Number(x) / cell - Math.round(Number(x) / cell))).toBeLessThan(0.01);
      expect(Math.abs(Number(y) / cell - Math.round(Number(y) / cell))).toBeLessThan(0.01);
    }
  });

  test("no circles: this face is made of pixels", () => {
    expect(generatedAvatar("grace")).not.toContain("<circle");
  });

  test("nothing typed into the login reaches the markup", () => {
    const svg = generatedAvatar('<svg onload="alert(1)">');
    expect(svg).not.toContain("alert");
    expect(svg).not.toContain("onload");
    // The one angle bracket pair is the document's own.
    expect(svg.startsWith("<svg ")).toBe(true);
  });
});
