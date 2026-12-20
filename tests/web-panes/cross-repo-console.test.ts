import { describe, expect, test } from "bun:test";

import type { RepositoryMeta } from "../../src/store/types";
import { NOW } from "./fixtures";
import { fixture } from "./fixture";

/**
 * `/issues` is the console over every repository the reader can read (0112): one list, one
 * record pane that writes through the selected issue's own repository routes, and a
 * `return_to` that brings the reader back to the page they were on.
 */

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
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

/** Two repositories the reader can read, and a third they cannot. */
function seeded(options: Parameters<typeof fixture>[0] = {}) {
  const built = fixture({
    userRepos: [
      { full_name: "acme/widgets", private: false, permissions: { push: true } },
      { full_name: "other/lib", private: false, permissions: { push: true } },
    ],
    ...options,
  });
  const { store } = built;
  store.repositories.put(meta("other/lib", ["hooks"]), 0);
  // Held in the store but absent from `/user/repos`, which is where access is decided: the
  // page must not read it, and nothing of it may reach the list.
  store.repositories.put({ ...meta("secret/thing"), private: true, visibility: "private" }, 0);
  store
    .repo("acme/widgets")
    .issues.put(issue("acme/widgets", 1, "Nearby bug", { assignees: ["octocat"] }), 0);
  store.repo("other/lib").issues.put(issue("other/lib", 3, "Far away bug", { updatedAt: NOW }), 0);
  store.repo("secret/thing").issues.put(issue("secret/thing", 7, "Unreadable bug"), 0);
  return built;
}

async function page(path: string, options: Parameters<typeof fixture>[0] = {}) {
  const { web, signedIn } = seeded(options);
  const cookie = await signedIn();
  const response = await web.request(path, { headers: { cookie } });
  return { status: response.status, html: await response.text() };
}

describe("the console over every repository the reader can read (0112)", () => {
  test("a row names its repository and links its selected form", async () => {
    const { status, html } = await page("/issues");
    expect(status).toBe(200);

    expect(html).toContain("Nearby bug");
    expect(html).toContain("Far away bug");
    // The repository is part of the row, because two repositories number independently.
    expect(html).toContain("other/lib#3");
    // The selection names the repository, and `#` is encoded so it is not a fragment.
    expect(html).toContain('href="/issues?selected=other%2Flib%233"');
  });

  test("a repository the reader cannot read contributes nothing", async () => {
    const { html } = await page("/issues");
    expect(html).not.toContain("Unreadable bug");
    expect(html).not.toContain("secret/thing");
  });

  test("the switcher offers the same four arrangements a repository console does", async () => {
    const { html } = await page("/issues");
    expect(html).toContain('class="seg" role="group" aria-label="View"');
    for (const view of ["board", "backlog", "issues", "gantt"]) {
      expect(html).toContain(`data-view="${view}"`);
    }
    // The console's default arrangement, so an address without `view=` draws the list.
    expect(html).toMatch(/data-view="issues"[^>]*aria-current="page"/);
  });

  test("the board view is the wall in this console's records pane, not a page of its own", async () => {
    const { status, html } = await page("/issues?view=board");
    expect(status).toBe(200);
    // One implementation: the same wall markup a repository console's board view draws,
    // and the same shell around it — the rail's filters and the record pane stay (0114).
    expect(html).toMatch(/class="console[^"]*console--views/);
    expect(html).toContain('class="board board--dense board--wall board--pane"');
    expect(html).toContain('aria-label="Filters"');
    expect(html).toContain('aria-label="Record"');
  });

  test("the board's scope line says one repository in the singular", async () => {
    expect((await page("/board")).html).toContain(">2 repos</span>");
    const one = await page("/board", {
      userRepos: [{ full_name: "acme/widgets", private: false, permissions: { push: true } }],
    });
    expect(one.html).toContain(">1 repo</span>");
  });

  test("a row opens the selected issue's own pane, whose forms point at its repository", async () => {
    const { html } = await page("/issues?selected=other%2Flib%233");
    expect(html).toContain("Far away bug");
    // The pane is the repository console's record component, addressed at the record's own
    // repository routes — one write path, not a second implementation (0112).
    expect(html).toContain('action="/other/lib/issues/3/comments"');
    expect(html).toContain('action="/other/lib/issues/3/state"');
    // …and it carries the page it was opened from, so the write comes back here.
    expect(html).toContain('name="return_to" value="/issues?selected=other%2Flib%233"');
    // A repository the reader cannot read has no such selection.
    const refused = await page("/issues?selected=secret%2Fthing%237");
    expect(refused.html).not.toContain("Unreadable bug");
    expect(refused.html).toContain("No record is selected.");
  });

  test("the filters are the search dialect, and the rail writes it", async () => {
    const { html } = await page("/issues");
    // One language: the box and the rail's rows set the same clauses.
    expect(html).toContain('name="q"');
    expect(html).toContain("q=repo%3Aother%2Flib");
    expect(html).toContain("topic%3Ahooks");
    expect(html).toContain("assignee%3A%40me");
    expect(html).toContain("author%3A%40me");
    expect(html).toContain("mentions%3A%40me");

    const narrowed = await page("/issues?q=repo%3Aother%2Flib");
    expect(narrowed.html).toContain("Far away bug");
    expect(narrowed.html).not.toContain("Nearby bug");

    // `@me` is the viewer, resolved the way every other search resolves it.
    const mine = await page("/issues?q=assignee%3A%40me");
    expect(mine.html).toContain("Nearby bug");
    expect(mine.html).not.toContain("Far away bug");
  });

  test("every arrangement it offers draws, and a signed-out reader signs in first", async () => {
    for (const view of ["backlog", "gantt"]) {
      const { status, html } = await page(`/issues?view=${view}`);
      expect(status).toBe(200);
      expect(html).toContain(`id="view-${view}"`);
    }

    const { web } = seeded();
    const response = await web.request("/issues");
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("/login");
  });

  test("a write returns to return_to, and a hostile one falls back", async () => {
    const { web, signedIn } = seeded();
    const cookie = await signedIn();
    const comment = async (returnTo: string) => {
      const response = await web.request("/other/lib/issues/3/comments", {
        method: "POST",
        headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ body: "A reply", return_to: returnTo }).toString(),
      });
      return response.headers.get("location");
    };

    expect(await comment("/issues?selected=other%2Flib%233")).toBe(
      "/issues?selected=other%2Flib%233",
    );
    // The field is not a redirect policy: each of these would leave the site if followed.
    for (const hostile of ["//evil.example", "https://evil.example", "/\\evil.example"]) {
      expect(await comment(hostile)).toBe("/other/lib/issues?selected=3");
    }
  });
});
