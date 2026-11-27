import { describe, expect, test } from "bun:test";

import { fixture } from "./fixture";

describe("the palette and the pane offer what the page already holds", () => {
  test("an issues console offers its rows as an Issues group", async () => {
    const { web, signedIn } = fixture();
    const cookie = await signedIn();

    const response = await web.request("/acme/widgets/issues?selected=1", {
      headers: { cookie },
    });
    expect(response.status).toBe(200);
    const page = await response.text();

    // The group is the page's own rows, in the palette's item shape, waiting for the
    // script to move it into the panel. It never carries a link the list does not.
    const start = page.indexOf('data-palette-records="true"');
    expect(start).toBeGreaterThan(-1);
    const group = page.slice(start, page.indexOf("</div>", start));
    expect(group).toContain('<p class="palette__group-title">Issues</p>');
    expect(group).toContain("data-palette-item");
    expect(group).toContain('data-label="#1 A bug open"');
    expect(group).toContain('href="/acme/widgets/issues?selected=1"');
    expect(group).toContain('class="hint">open</span>');

    // Filtering is the palette's one item list, so the records hide and show with the
    // static places and commands rather than through a second filter.
    expect(page).toContain('querySelectorAll("[data-palette-item]")');
    expect(page).toContain('querySelector("[data-palette-records]")');
  });

  test("a page with no rows draws no records group", async () => {
    // The list read failed, so the page holds no row to offer.
    const { web, signedIn } = fixture({
      fail: (path) => path === "/repos/acme/widgets/issues",
    });
    const cookie = await signedIn();

    const failed = await web.request("/acme/widgets/issues", { headers: { cookie } });
    expect(failed.status).toBe(200);
    expect(await failed.text()).not.toContain('data-palette-records="true"');

    // A page that never had records has no group either, so the heading is never empty.
    const home = await web.request("/repositories", { headers: { cookie } });
    expect(home.status).toBe(200);
    expect(await home.text()).not.toContain('data-palette-records="true"');
  });

  test("a blob carries the find hooks; a directory has no lines to find", async () => {
    const { web, signedIn } = fixture({ text: "const one = 1;\nconst two = 2;\n" });
    const cookie = await signedIn();

    const blob = await web.request("/acme/widgets/blob/main/src/index.ts", {
      headers: { cookie },
    });
    expect(blob.status).toBe(200);
    const code = await blob.text();
    expect(code).toContain('data-find-in-file="true" hidden=""');
    expect(code).toContain("data-find-input");
    expect(code).toContain("data-find-count");
    expect(code).toContain('placeholder="Find in file"');
    // The script is the enhancement, not the renderer: the lines are server-drawn.
    expect(code).toContain('class="code__line"');

    const dir = await web.request("/acme/widgets/tree/main/src", { headers: { cookie } });
    expect(dir.status).toBe(200);
    const listing = await dir.text();
    expect(listing).toContain('class="console-tabs"');
    expect(listing).not.toContain("data-find-in-file");
  });
});
