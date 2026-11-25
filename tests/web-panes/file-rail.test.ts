import { describe, expect, test } from "bun:test";

import { fixture } from "./fixture";

describe("the file rail and the record pane", () => {
  /** Eight lines, so the fixture's two blame ranges are ranges and not single lines. */
  const TEXT = Array.from({ length: 8 }, (_, index) => `const line${index + 1} = ${index};`).join(
    "\n",
  );

  test("the rail names the other branches at the same path", async () => {
    const { web, signedIn } = fixture({
      text: TEXT,
      branches: ["main", "a1", "a2", "a3", "a4", "a5", "a6", "next", "topic/docs", "zzz"],
    });
    const cookie = await signedIn();

    const response = await web.request("/acme/widgets/blob/main/src/index.ts", {
      headers: { cookie },
    });
    expect(response.status).toBe(200);
    const page = await response.text();

    // The group is the tree's sibling, and it starts from the branch being read.
    const group = page.slice(page.indexOf('rail-title">Branches'));
    expect(group).toContain("Branches");
    // The current branch is the page, and it is the same file, not the repository root.
    expect(group).toContain(
      'class="rail-link" href="/acme/widgets/blob/main/src/index.ts" aria-current="page"',
    );
    // Another branch carries the path the reader is looking at.
    expect(group).toContain('href="/acme/widgets/blob/next/src/index.ts"');
    // A branch named with a slash is one ref, not one more path segment.
    expect(group).toContain('href="/acme/widgets/blob/topic/docs/src/index.ts"');
    // Sorted by name: the current branch first, then the rest.
    const main = page.indexOf('href="/acme/widgets/blob/main/src/index.ts"');
    const next = page.indexOf('href="/acme/widgets/blob/next/src/index.ts"');
    const topic = page.indexOf('href="/acme/widgets/blob/topic/docs/src/index.ts"');
    expect(main).toBeGreaterThan(-1);
    expect(main).toBeLessThan(next);
    expect(next).toBeLessThan(topic);
    // The list stops at eight others and hands the rest to the full list.
    expect(page).not.toContain('href="/acme/widgets/blob/zzz/src/index.ts"');
    expect(page).toContain('href="/acme/widgets/branches"');
    expect(page).toContain("All branches");
  });

  test("a repository with one branch grows no branch group", async () => {
    const { web, signedIn } = fixture({ text: TEXT });
    const cookie = await signedIn();

    const response = await web.request("/acme/widgets/blob/main/src/index.ts", {
      headers: { cookie },
    });
    expect(response.status).toBe(200);
    const page = await response.text();

    // The tree is the rail's only section: no branch heading, and nothing to switch to.
    const rail = page.slice(
      page.indexOf('class="console-rail"'),
      page.indexOf('class="console-main'),
    );
    expect(rail).toContain(">Tree<");
    expect(rail).not.toMatch(/rail-title">Branches/);
    expect(rail).not.toContain('href="/acme/widgets/branches"');
  });

  test("the record pane names the blame ranges and links each commit", async () => {
    const { web, signedIn } = fixture({ text: TEXT, blame: true });
    const cookie = await signedIn();

    const response = await web.request("/acme/widgets/blob/main/src/index.ts", {
      headers: { cookie },
    });
    expect(response.status).toBe(200);
    const page = await response.text();

    // The ranges, the abbreviation and who owns them, as the pane draws them.
    expect(page).toContain("lines 1–4");
    expect(page).toContain("lines 5–8");
    expect(page).toContain("c0ffee1");
    expect(page).toContain("anner");
    expect(page).toContain("bjorn");
    // The sha is the way to the commit; the head is the way to the full blame.
    expect(page).toContain('href="/acme/widgets/commit/c0ffee1000000000000000000000000000000000"');
    expect(page).toContain('href="/acme/widgets/blame/main/src/index.ts"');
    expect(page).toContain(">Full blame<");
  });
});
