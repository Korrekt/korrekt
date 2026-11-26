import { describe, expect, test } from "bun:test";

import { NOW } from "./fixtures";
import { fixture } from "./fixture";

const stamp = new Date(NOW * 1000).toISOString();

/** One row of the list the four views project; only the fields 0097 reads are set. */
function row(number: number, overrides: Record<string, unknown> = {}) {
  return {
    number,
    title: `Issue ${number}`,
    state: "open",
    user: { login: "octocat" },
    labels: [],
    assignees: [],
    milestone: null,
    comments: 0,
    created_at: stamp,
    updated_at: stamp,
    ...overrides,
  };
}

async function page(path: string, options: Parameters<typeof fixture>[0] = {}) {
  const { web, signedIn } = fixture(options);
  const cookie = await signedIn();
  const response = await web.request(path, { headers: { cookie } });
  return { status: response.status, html: await response.text() };
}

describe("the issue console's four views (0097)", () => {
  test("one switcher, in order, with the current view marked and the filters counted", async () => {
    const { status, html } = await page("/acme/widgets/issues");
    expect(status).toBe(200);
    // One shell for all four: the views class keeps the thread's rail disclosure.
    expect(html).toMatch(/class="console console--thread console--views"/);
    expect(html).toContain('class="seg" role="group" aria-label="View"');

    const order = ["board", "backlog", "issues", "gantt"].map((view) =>
      html.indexOf(`data-view="${view}"`),
    );
    expect(order.every((index) => index > 0)).toBe(true);
    expect(order).toEqual([...order].sort((left, right) => left - right));
    expect(html).toMatch(/data-view="issues"[^>]*aria-current="page"/);
    expect(html).not.toMatch(/data-view="board"[^>]*aria-current/);

    // The list is the default, so its own segment writes no `view=`.
    expect(html).toContain('href="/acme/widgets/issues?view=backlog"');
    expect(html).toContain('href="/acme/widgets/issues?view=board"');
    expect(html).toContain('href="/acme/widgets/issues?view=gantt"');
    expect(html).toContain('href="/acme/widgets/issues"');

    // Below 1180 the rail is the bar's disclosure, exactly as in the list console.
    expect(html).toContain('id="console-filters"');
    expect(html).toContain('<label class="filter-toggle" for="console-filters">');
    expect(html).toContain("console-rail--strip");
    expect(html).toMatch(/Open · all milestones\s*· 1 record/);
  });

  test("an unknown view falls back to the list; so does `?view=issues`", async () => {
    for (const path of ["/acme/widgets/issues?view=calendar", "/acme/widgets/issues?view=issues"]) {
      const { html } = await page(path);
      expect(html).toContain('class="crow"');
      expect(html).toMatch(/data-view="issues"[^>]*aria-current="page"/);
      expect(html).not.toContain('id="view-gantt"');
    }
  });

  test("the backlog keeps only no-milestone/no-start issues, in 0097's order", async () => {
    const { html } = await page(
      "/acme/widgets/issues?view=backlog&labels=bug&assignee=octocat&milestone=0.5&sort=created",
      {
        issues: [
          row(1, { milestone: { number: 2, title: "0.4.1" } }),
          row(3, { priority: "high", due_on: "2023-12-20" }),
          row(2, { priority: "urgent" }),
          row(5, { priority: "high", due_on: "2023-11-30" }),
          row(6),
          row(7, { priority: "low", start_on: "2023-11-20" }),
          row(9, { priority: "low" }),
        ],
      },
    );
    expect(html).toContain('id="view-backlog"');
    expect(html).toContain("Backlog · not in a milestone and not started");
    expect(html).toContain('class="vrow vrow--head"');
    expect(html).not.toContain('class="crow"');

    const order = [...html.matchAll(/class="vrow__num">#(\d+)</g)].map((match) => match[1]);
    expect(order).toEqual(["2", "5", "3", "9", "6"]);
    // A due date alone keeps its row; a start or a milestone takes it out.
    expect(html).toContain("#1</span>");
    expect(html).not.toMatch(/vrow__num">#7</);

    // Every row link keeps the reader in the view and keeps the filters they arrived with.
    expect(html).toContain(
      'href="/acme/widgets/issues?selected=2&amp;labels=bug&amp;assignee=octocat&amp;milestone=0.5&amp;sort=created&amp;view=backlog"',
    );
    // Placing an issue is the issue's existing edit form, linked; the view invents no write.
    expect(html).toContain('href="/acme/widgets/issues/2/edit"');
    expect(html).toContain("Place in milestone");
    expect(html).toMatch(/pill pill--fail">urgent</);
    expect(html).toContain("20 Dec");
    expect(html).toContain("No date");
  });

  test("the filters and the view stay in links, including the rail's", async () => {
    const { html } = await page(
      "/acme/widgets/issues?labels=bug&assignee=octocat&milestone=0.5&sort=created",
      { issues: [row(1)] },
    );
    // A switch is the same query, so the filters travel with it.
    expect(html).toContain(
      'href="/acme/widgets/issues?labels=bug&amp;assignee=octocat&amp;milestone=0.5&amp;sort=created&amp;view=gantt"',
    );
    // A row opens the record without dropping what was being read.
    expect(html).toContain(
      'href="/acme/widgets/issues?selected=1&amp;labels=bug&amp;assignee=octocat&amp;milestone=0.5&amp;sort=created"',
    );
    // The rail narrows in place: its state link keeps the other filters.
    expect(html).toContain(
      'href="/acme/widgets/issues?state=closed&amp;labels=bug&amp;assignee=octocat&amp;milestone=0.5&amp;sort=created"',
    );

    const backlog = await page("/acme/widgets/issues?view=backlog&labels=bug", {
      issues: [row(1)],
    });
    expect(backlog.html).toContain(
      'href="/acme/widgets/issues?state=closed&amp;labels=bug&amp;view=backlog"',
    );
  });

  test("an empty backlog says nothing is unplaced", async () => {
    const { html } = await page("/acme/widgets/issues?view=backlog", {
      issues: [row(1, { milestone: { number: 1, title: "0.4.1" } })],
    });
    expect(html).toContain("Nothing is unplaced");
    expect(html).not.toContain('class="vrow"');
  });

  test("the Gantt draws a bar, a point, a milestone order and an empty track", async () => {
    const { html } = await page("/acme/widgets/issues?view=gantt", {
      issues: [
        row(1, {
          title: "Hook verifier",
          start_on: "2023-11-16",
          due_on: "2023-11-20",
          milestone: { number: 2, title: "0.4.1", due_on: "2023-11-28" },
        }),
        row(2, {
          title: "Avatar route",
          due_on: "2023-11-10",
          milestone: { number: 2, title: "0.4.1", due_on: "2023-11-28" },
        }),
        row(5, {
          title: "Merge queue",
          start_on: "2023-11-30",
          due_on: "2023-12-11",
          milestone: { number: 5, title: "0.5", due_on: "2023-12-18" },
        }),
        row(3, { title: "No dates here" }),
      ],
    });
    expect(html).toContain('id="view-gantt"');
    expect(html).toContain("Gantt · start to due, by milestone");
    // The window is Monday 6 November to Sunday 17 December: 42 day columns, today marked.
    expect(html).toMatch(/class="gantt" style="[^"]*--days: 42;/);
    expect(html).toMatch(/--today: [\d.]+%/);
    expect(html).toContain("grid-template-columns: repeat(42, minmax(0, 1fr))");
    expect(html).toContain("November 2023");
    expect(html).toContain("December 2023");
    expect(html).toContain("6 Nov");
    expect(html).toMatch(/Today is \d+ \w+\./);

    // A start and a due make an inclusive bar; a due alone is a point.
    expect(html).toContain('class="gantt__bar"');
    expect(html).toContain("5 days");
    expect(html).toMatch(/class="gantt__point"[^>]*title="#2 due 10 Nov"/);
    expect(html).not.toMatch(/gantt__bar[^>]*title="#2 /);

    // Milestone number order, "No milestone" last, and an undated row keeps its empty track.
    const milestones = html.indexOf(">0.4.1<");
    const next = html.indexOf(">0.5<");
    const none = html.indexOf(">No milestone<");
    expect(milestones).toBeGreaterThan(-1);
    expect(milestones).toBeLessThan(next);
    expect(next).toBeLessThan(none);
    expect(html).toContain("2 open · 0 closed");
    expect(html).toMatch(/#3<\/span>[\s\S]*?<div class="gantt__track"><\/div>/);
  });

  test("a list with no dates says so instead of drawing an axis", async () => {
    const { html } = await page("/acme/widgets/issues?view=gantt", {
      issues: [row(1), row(2, { start_on: null })],
    });
    expect(html).toContain("No issue in this list has a date");
    expect(html).not.toContain('class="gantt"');
  });

  test("the board draws the project's columns and cards, and links them into this console", async () => {
    const { html } = await page("/acme/widgets/issues?view=board", {
      issues: [row(1, { priority: "urgent", due_on: "2023-11-20" })],
      projects: [{ id: 7, name: "Release 2.0", body: "What ships next", state: "open" }],
      board: {
        project: { id: 7, name: "Release 2.0", body: "What ships next", state: "open" },
        columns: [
          {
            id: 1,
            name: "Todo",
            cards: [
              { id: 1, number: 1, title: "Issue 1", content_type: "Issue" },
              { id: 2, number: 9, title: "Not in the list", content_type: "Issue" },
            ],
          },
          { id: 2, name: "Done", cards: [] },
        ],
      },
    });
    expect(html).toContain('id="view-board"');
    expect(html).toContain("Board · a strip of columns");
    expect(html).toContain("Release 2.0");
    expect(html).toContain('class="board__column"');
    expect(html).toContain("Todo");
    expect(html).toContain("Done");
    expect(html).toContain("No cards");
    expect(html).toContain('href="/acme/widgets/issues?selected=1&amp;view=board&amp;board=7"');
    // A card outside the loaded rows still draws its number and title.
    expect(html).toContain("Not in the list");
    expect(html).toContain('href="/acme/widgets/issues?selected=9&amp;view=board&amp;board=7"');
    // Priority and due date are read from the rows already loaded; no extra read.
    expect(html).toMatch(/pill pill--fail">urgent</);
    expect(html).toContain("due 20 Nov");
    expect(html).toContain('href="/acme/widgets/projects"');
    // The move form is the board page's, and this view draws none of it.
    expect(html).not.toContain("board__add");
  });

  test("a repository with no board is a note, not a failed page", async () => {
    const { status, html } = await page("/acme/widgets/issues?view=board", {
      issues: [row(1)],
    });
    expect(status).toBe(200);
    expect(html).toContain("has no board yet");
    expect(html).toContain('href="/acme/widgets/projects"');
    expect(html).not.toContain('class="board"');
  });

  test("a failed list read is the pane's failure in every view, never an empty one", async () => {
    const options = { fail: (path: string) => path === "/repos/acme/widgets/issues" };
    for (const view of ["backlog", "gantt"]) {
      const { status, html } = await page(`/acme/widgets/issues?view=${view}`, options);
      expect(status).toBe(200);
      expect(html).toContain("The records could not be read.");
      expect(html).toContain("the projection could not be read");
      expect(html).not.toContain("Nothing is unplaced");
      expect(html).not.toContain("No issue in this list has a date");
    }
  });

  test("a failing board read is still no board, not a page failure", async () => {
    const { status, html } = await page("/acme/widgets/issues?view=board", {
      issues: [row(1)],
      fail: (path) => path === "/repos/acme/widgets/projects",
    });
    expect(status).toBe(200);
    expect(html).toContain("has no board yet");
    expect(html).toContain('class="console-side"');
  });
});
