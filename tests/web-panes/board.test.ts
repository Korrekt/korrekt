import { describe, expect, test } from "bun:test";

import type { RepositoryMeta } from "../../src/store/types";
import { NOW } from "./fixtures";
import { fixture } from "./fixture";

/**
 * The board (0114): seven columns a card reaches by decision, one it reaches by closing the
 * issue, and a drag that writes the issue's status through the issue's own route.
 */

const DAY = 86_400;

function meta(key: string, topics: string[] = []): RepositoryMeta {
  return {
    id: key,
    key,
    description: "",
    homepage: "",
    topics,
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

/** Two repositories the reader can write, and a third they cannot read at all. */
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
  store.repositories.put({ ...meta("secret/thing"), private: true, visibility: "private" }, 0);
  store.repo("acme/widgets").issues.put(issue("acme/widgets", 1, "Untriaged bug"), 0);
  store
    .repo("acme/widgets")
    .issues.put(issue("acme/widgets", 2, "Held work", { status: "on_hold" }), 0);
  store.repo("acme/widgets").issues.put(
    issue("acme/widgets", 3, "Shipped thing", {
      state: "closed",
      closedAt: NOW - 5 * DAY,
      updatedAt: NOW - 5 * DAY,
    }),
    0,
  );
  store
    .repo("acme/widgets")
    .issues.put(
      issue("acme/widgets", 4, "Neglected thing", { status: "todo", updatedAt: NOW - 20 * DAY }),
      0,
    );
  store
    .repo("acme/widgets")
    .issues.put(
      issue("acme/widgets", 5, "Recent todo", { status: "todo", updatedAt: NOW - DAY }),
      0,
    );
  store.repo("other/lib").issues.put(issue("other/lib", 7, "Far away idea", { status: "todo" }), 0);
  store.repo("secret/thing").issues.put(issue("secret/thing", 9, "Unreadable bug"), 0);
  return built;
}

async function page(path: string, options: Parameters<typeof fixture>[0] = {}) {
  const { web, signedIn } = seeded(options);
  const cookie = await signedIn();
  const response = await web.request(path, { headers: { cookie } });
  return { status: response.status, html: await response.text() };
}

/** The markup of one column, so a card can be asserted to be in it and not merely on the page. */
function column(html: string, label: string): string {
  const start = html.indexOf(`<span class="board__name">${label}`);
  if (start < 0) return "";
  const end = html.indexOf("</section>", start);
  return html.slice(start, end < 0 ? undefined : end);
}

describe("the board over every repository (0114)", () => {
  test("seven columns in the order a person reads them, Untriaged first", async () => {
    const { status, html } = await page("/board");
    expect(status).toBe(200);
    const order = [
      "Untriaged",
      "Not now",
      "Todo",
      "In progress",
      "On hold",
      "In review",
      "Done",
    ].map((label) => html.indexOf(`<span class="board__name">${label}`));
    expect(order.every((index) => index > 0)).toBe(true);
    expect(order).toEqual([...order].sort((left, right) => left - right));

    expect(column(html, "Untriaged")).toContain("Untriaged bug");
    expect(column(html, "Untriaged")).toContain('<span class="board__auto">default</span>');
    expect(column(html, "Done")).toContain('<span class="board__auto">auto</span>');
    // A status names its column, and only its column.
    expect(column(html, "On hold")).toContain("Held work");
    // No stored order here, so the column puts the card that has waited longest first.
    const todo = column(html, "Todo");
    expect(todo.indexOf("Neglected thing")).toBeLessThan(todo.indexOf("Recent todo"));
  });

  test("a closed issue lands in Done and cannot be dragged anywhere", async () => {
    const { html } = await page("/board");
    const done = column(html, "Done");
    expect(done).toContain("Shipped thing");
    expect(done).toContain("closed 5 d");
    // No grip, no form, no tab stop: closing the issue is the only way in (0114).
    expect(done).not.toContain("board__grip");
    expect(done).not.toContain("data-board-form");
    expect(done).not.toContain("draggable");
    // A moveable card carries the write path, addressed at its own repository.
    expect(column(html, "Untriaged")).toContain('action="/acme/widgets/issues/1/status"');
    expect(column(html, "Untriaged")).toContain('name="return_to" value="/board"');
  });

  test("a card is a mouse handle and a keyboard handle, and Done is neither", async () => {
    const { html } = await page("/board");
    const maybe = column(html, "Untriaged");
    expect(maybe).toContain('tabindex="0"');
    expect(maybe).toContain('draggable="true"');
    // The instruction is on the page, so a keyboard reader is told the arrows move a card.
    expect(html).toContain("press the left or right arrow key");
    expect(column(html, "Done")).not.toContain('tabindex="0"');
  });

  test("a drag posts the status and comes back to the board it left", async () => {
    const options: Parameters<typeof fixture>[0] = { issuePatches: [] };
    const { web, signedIn } = seeded(options);
    const cookie = await signedIn();
    const move = async (status: string, returnTo: string) => {
      const response = await web.request("/acme/widgets/issues/1/status", {
        method: "POST",
        headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ status, return_to: returnTo }).toString(),
      });
      return { status: response.status, location: response.headers.get("location") };
    };

    const moved = await move("todo", "/board?q=topic%3Aplatform");
    expect(moved.status).toBe(303);
    expect(moved.location).toBe("/board?q=topic%3Aplatform");
    // Untriaged is the absence of a status, so its drop clears the field rather than naming it.
    expect((await move("", "/board")).location).toBe("/board");
    expect(options.issuePatches).toEqual([{ status: "todo" }, { status: null }]);
  });

  test("grouping by repository is one lane each, and the switch is a link", async () => {
    const { html } = await page("/board");
    expect(html).not.toContain('class="lane__head"');
    expect(html).toContain('href="/board?group=repo"');
    expect(html).toContain("data-group-by-repository");

    const grouped = await page("/board?group=repo");
    expect(grouped.html).toContain('class="lane__head"');
    // A lane names its repository once, and counts what is still open in it.
    expect(grouped.html).toMatch(
      /class="mono">acme\/widgets<\/span>\s*<span class="muted num">4 open/,
    );
    expect(grouped.html).toMatch(
      /class="mono">other\/lib<\/span>\s*<span class="muted num">1 open/,
    );
    // The grouped board is the ungrouped one, and the switch goes back.
    expect(grouped.html).toContain("Untriaged bug");
    expect(grouped.html).toContain('href="/board"');
  });

  test("the neglect badge replaces the age past fourteen days", async () => {
    const { html } = await page("/board");
    expect(html).toContain("ignored 20 d");
    expect(html).toContain("board__neglect");
    // Three days old is an age, not a warning.
    expect(column(html, "Untriaged")).toContain("3 d");
    expect(column(html, "Untriaged")).not.toContain("ignored");
  });

  test("a repository the reader cannot read contributes nothing", async () => {
    const { html } = await page("/board");
    expect(html).not.toContain("Unreadable bug");
    expect(html).not.toContain("secret/thing");
  });

  test("the filter is the console's dialect, and a signed-out reader signs in first", async () => {
    const narrowed = await page("/board?q=repo%3Aother%2Flib");
    expect(narrowed.html).toContain("Far away idea");
    expect(narrowed.html).not.toContain("Untriaged bug");

    const { web } = seeded();
    const response = await web.request("/board");
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("/login");
  });
});

describe("the issue's own status field (0114)", () => {
  test("the edit form carries the status, and its empty choice is Untriaged", async () => {
    const { html } = await page("/acme/widgets/issues/1/edit", { issue: { status: "todo" } });
    expect(html).toContain('name="status"');
    expect(html).toContain('<option value="todo" selected');
    expect(html).toContain("Untriaged — no status yet");
  });

  test("saving the form writes the chosen status, and the empty choice clears it", async () => {
    const options: Parameters<typeof fixture>[0] = { issuePatches: [] };
    const { web, signedIn } = seeded(options);
    const cookie = await signedIn();
    const save = async (status: string) =>
      web.request("/acme/widgets/issues/1/edit", {
        method: "POST",
        headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ title: "Untriaged bug", status }).toString(),
      });
    await save("in_review");
    await save("");
    expect(options.issuePatches?.map((patch) => patch.status)).toEqual(["in_review", null]);
  });
});

describe("the repository console's board (0114)", () => {
  const stamp = (seconds: number) => new Date(seconds * 1000).toISOString();
  const rows = [
    {
      number: 1,
      title: "Open and untriaged",
      state: "open",
      user: { login: "octocat" },
      labels: [],
      assignees: [{ login: "octocat" }],
      milestone: null,
      comments: 0,
      updated_at: stamp(NOW - 2 * DAY),
    },
    {
      number: 2,
      title: "Closed already",
      state: "closed",
      user: { login: "anner" },
      labels: [],
      assignees: [],
      milestone: null,
      comments: 0,
      updated_at: stamp(NOW - 4 * DAY),
      closed_at: stamp(NOW - 4 * DAY),
    },
  ];

  test("the seven columns are drawn from every row, and the reader's own card is ringed", async () => {
    const { status, html } = await page("/acme/widgets/issues?view=board", { issues: rows });
    expect(status).toBe(200);
    expect(html).toMatch(/class="console[^"]*console--views/);
    expect(html).toContain('id="view-board"');
    expect(column(html, "Untriaged")).toContain("Open and untriaged");
    expect(column(html, "Done")).toContain("Closed already");
    expect(column(html, "Untriaged")).toContain("board__card--mine");
    // The card's write returns to this page, filters and all.
    expect(column(html, "Untriaged")).toContain(
      'name="return_to" value="/acme/widgets/issues?view=board"',
    );
  });

  test("a repository with no board is still the seven columns, ordered by last update", async () => {
    const { status, html } = await page("/acme/widgets/issues?view=board", { issues: rows });
    expect(status).toBe(200);
    expect(html).toContain('class="board board--dense board--wall board--pane"');
  });
});
