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

  test("one curve and one or two carves, all inside the box", () => {
    const svg = generatedAvatar("octocat");
    const paths = [...svg.matchAll(/<path d="([^"]+)"/g)];
    // Every family draws the curve, then one carve; the double-carve family adds a second.
    expect(paths.length === 2 || paths.length === 3).toBe(true);
    expect(svg).not.toContain("<circle");
    for (const [, d] of paths) {
      for (const pair of d!.matchAll(/([\d.]+) ([\d.]+)/g)) {
        const x = Number(pair[1]);
        const y = Number(pair[2]);
        expect(x).toBeGreaterThanOrEqual(0);
        expect(x).toBeLessThanOrEqual(100);
        expect(y).toBeGreaterThanOrEqual(0);
        expect(y).toBeLessThanOrEqual(100);
      }
    }
  });

  test("the curve is the foreground and every carve is the background", () => {
    const svg = generatedAvatar("grace");
    const fills = [...svg.matchAll(/<path d="[^"]+" fill="([^"]+)"/g)].map((m) => m[1]);
    expect(fills.length >= 2).toBe(true);
    expect(fills[0]).not.toBe(fills[1]);
    for (const fill of fills.slice(1)) expect(fill).toBe(fills[1]);
  });

  test("nothing typed into the login reaches the markup", () => {
    const svg = generatedAvatar('<svg onload="alert(1)">');
    expect(svg).not.toContain("alert");
    expect(svg).not.toContain("onload");
    // The one angle bracket pair is the document's own.
    expect(svg.startsWith("<svg ")).toBe(true);
  });
});
