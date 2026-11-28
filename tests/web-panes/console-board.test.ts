import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import type { RepositoryMeta } from "../../src/store/types";
import { NOW } from "./fixtures";
import { fixture } from "./fixture";

/**
 * The board is the console's records pane, not a page of its own (0114): `?view=board`
 * keeps the rail on the left and the record pane on the right, and only the middle column
 * becomes the wall. A card is a link that selects — a drag is still the write.
 */

const DAY = 86_400;

function meta(key: string): RepositoryMeta {
  return {
    id: key,
    key,
    description: "",
    homepage: "",
    topics: [],
    private: false,
    archived: false,
    defaultBranch: "main",
    createdAt: NOW,
    updatedAt: NOW,
    createdBy: { sub: "user-1", login: "octocat" },
    version: 1,
  };
}

function issue(
  key: string,
  number: number,
  title: string,
  overrides: Record<string, unknown> = {},
) {
  return {
    id: `${key}#${number}`,
    version: 1,
    number,
    title,
    body: `${title} body`,
    state: "open" as const,
    locked: false,
    author: { sub: "user-2", login: "anner" },
    assignees: [] as string[],
    labels: [] as string[],
    commentCount: 0,
    createdAt: NOW - 30 * DAY,
    updatedAt: NOW - 3 * DAY,
    ...overrides,
  };
}

/** Two repositories the reader can write, and one they cannot read: the cross-scope page. */
function seeded(options: Parameters<typeof fixture>[0] = {}) {
  const built = fixture({
    userRepos: [
      { full_name: "acme/widgets", private: false, permissions: { push: true } },
      { full_name: "other/lib", private: false, permissions: { push: true } },
    ],
    ...options,
  });
  const { store } = built;
  store.repositories.put(meta("other/lib"), 0);
  store.repo("acme/widgets").issues.put(issue("acme/widgets", 1, "Nearby bug"), 0);
  store
    .repo("acme/widgets")
    .issues.put(issue("acme/widgets", 2, "Second nearby bug", { status: "todo" }), 0);
  store.repo("other/lib").issues.put(issue("other/lib", 3, "Far away bug", { status: "todo" }), 0);
  return built;
}

async function page(path: string, options: Parameters<typeof fixture>[0] = {}) {
  const { web, signedIn } = seeded(options);
  const cookie = await signedIn();
  const response = await web.request(path, { headers: { cookie } });
  return { status: response.status, html: await response.text() };
}

/** The markup of the records column: the wall has to be inside it, not merely on the page. */
function recordsPane(html: string): string {
  const start = html.indexOf('aria-label="Records"');
  const end = html.indexOf('<aside class="console-side"');
  return start < 0 || end < 0 ? "" : html.slice(start, end);
}

/** The markup of one column, so a card can be asserted to be in it and not merely on the page. */
function column(html: string, label: string): string {
  const start = html.indexOf(`<span class="board__name">${label}`);
  if (start < 0) return "";
  const end = html.indexOf("</section>", start);
  return html.slice(start, end < 0 ? undefined : end);
}

describe("the board in the console over every repository (0114)", () => {
  test("the wall renders in the records pane, with the rail and the record pane beside it", async () => {
    const { status, html } = await page("/issues?view=board");
    expect(status).toBe(200);
    // The console shell, not a second page: the filters are still the rail…
    expect(html).toMatch(/<aside class="console-rail" aria-label="Filters">/);
    expect(html).toContain('name="q"');
    // …the wall is what the records column holds…
    const records = recordsPane(html);
    expect(records).toContain('class="board board--dense board--wall board--pane"');
    expect(records).toContain("data-board-column");
    expect(records).toContain("Nearby bug");
    // …and the record pane is still on the right.
    expect(html).toContain('<aside class="console-side" aria-label="Record">');
    // No heading, lede and note above the columns: the bar carries the switcher.
    expect(records).not.toContain("view__head");
    expect(records).not.toContain("view__note");
  });

  test("a card is a selection, and the record pane draws what it selected", async () => {
    const { html } = await page("/issues?view=board");
    // The card link is the same wall with this record selected: a click stays here.
    expect(html).toContain('href="/issues?selected=acme%2Fwidgets%231&amp;view=board"');
    expect(html).toContain('href="/issues?selected=other%2Flib%233&amp;view=board"');

    const selected = await page("/issues?view=board&selected=other%2Flib%233");
    expect(selected.html).toContain("Far away bug");
    expect(selected.html).toContain("console--reading");
    // The wall is still drawn, and the card the pane is showing says so.
    expect(recordsPane(selected.html)).toContain("board--pane");
    expect(selected.html).toMatch(/data-number="3"[^>]*aria-current="true"/);
    // The pane is the record's own, with its repository's write paths.
    expect(selected.html).toContain('action="/other/lib/issues/3/comments"');
  });

  test("a drop writes the status and returns to the board view", async () => {
    const options: Parameters<typeof fixture>[0] = { issuePatches: [] };
    const { web, signedIn } = seeded(options);
    const cookie = await signedIn();
    const response = await web.request("/acme/widgets/issues/1/status", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        status: "in_progress",
        return_to: "/acme/widgets/issues?view=board",
      }).toString(),
    });
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("/acme/widgets/issues?view=board");
    expect(options.issuePatches).toEqual([{ status: "in_progress" }]);
    // The card's own form says the same, so a drop lands back on the wall it left.
    const { html } = await page("/issues?view=board");
    expect(column(html, "Todo")).toContain('name="return_to" value="/issues?view=board"');
    // The card drags; its link does not, or the drag would move the link and never post.
    expect(column(html, "Todo")).toContain('draggable="true"');
    expect(column(html, "Todo")).toContain('draggable="false"');
  });

  test("the only board control is the grouping, and it sits with the switcher", async () => {
    const { html } = await page("/issues?view=board");
    const bar = html.slice(
      html.indexOf('class="view-switch"'),
      html.indexOf('class="console-list"'),
    );
    expect(bar).toContain("data-group-by-repository");
    expect(bar).toContain('href="/issues?view=board&amp;group=repo"');
    // The filter box and Mine stay where every filter is: the rail on the left.
    expect(html).toContain('name="q"');
    expect(html).toContain("assignee%3A%40me");

    const grouped = await page("/issues?view=board&group=repo");
    expect(grouped.html).toContain('class="lane__head"');
    expect(grouped.html).toMatch(/class="mono">acme\/widgets<\/span>/);
    // A filter click keeps the grouping rather than silently losing it.
    expect(grouped.html).toContain("group=repo");
    expect(recordsPane(grouped.html)).toContain("board--pane");
  });
});

describe("the board in a repository console (0114)", () => {
  const stamp = (seconds: number) => new Date(seconds * 1000).toISOString();
  const rows = [
    {
      number: 1,
      title: "Open and untriaged",
      state: "open",
      user: { login: "octocat" },
      labels: [],
      assignees: [],
      milestone: null,
      comments: 0,
      updated_at: stamp(NOW - 2 * DAY),
    },
    {
      number: 2,
      title: "Chosen card",
      state: "open",
      user: { login: "octocat" },
      labels: [],
      assignees: [],
      milestone: null,
      comments: 0,
      updated_at: stamp(NOW - 3 * DAY),
    },
  ];

  test("it has the same structure: the rail, the wall in the pane, the record pane", async () => {
    const { status, html } = await page("/acme/widgets/issues?view=board", { issues: rows });
    expect(status).toBe(200);
    expect(html).toMatch(/class="console[^"]*console--views/);
    expect(html).toMatch(/<aside class="console-rail" aria-label="Filters">/);
    expect(recordsPane(html)).toContain('class="board board--dense board--wall board--pane"');
    expect(html).toContain('<aside class="console-side" aria-label="Record">');
    // A card selects in this console too, and a `#12` is enough here: one repository.
    expect(html).toContain('href="/acme/widgets/issues?selected=2&amp;view=board"');
  });

  test("the selected card is the record the pane reads", async () => {
    const { html } = await page("/acme/widgets/issues?view=board&selected=2", { issues: rows });
    expect(html).toContain("Chosen card");
    expect(recordsPane(html)).toContain('data-number="2"');
    expect(html).toMatch(/data-number="2"[^>]*aria-current="true"/);
    expect(html).toContain('action="/acme/widgets/issues/2/comments"');
  });
});

describe("the pane wall's contract (0114)", () => {
  const design = join(import.meta.dir, "..", "..", "docs/contributor/design");

  test("the mock and the stylesheet name the same pane wall", () => {
    const css = readFileSync(join(design, "framework.css"), "utf8");
    const mock = readFileSync(join(design, "mocks/console-views.html"), "utf8");
    expect(mock).toContain("board board--dense board--wall board--pane");
    expect(css).toContain(".board--pane {");
    // The readable minimum is the point of the scroll: a column below the strip's 232px
    // is a column of truncated words, and it is what the wall avoids rather than does.
    const rule = css.slice(
      css.indexOf(".board--pane {"),
      css.indexOf("}", css.indexOf(".board--pane {")),
    );
    expect(rule).toContain("repeat(7, minmax(232px, 1fr))");
    // The console's board is no longer a class that removes the rail and the record pane.
    expect(css).not.toContain(".console--board");
  });
});
