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

  test("nothing typed into the login reaches the markup", () => {
    const svg = generatedAvatar('<svg onload="alert(1)">');
    expect(svg).not.toContain("alert");
    expect(svg).not.toContain("onload");
    // The one angle bracket pair is the document's own.
    expect(svg.startsWith("<svg ")).toBe(true);
  });
});
