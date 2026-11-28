import { describe, expect, test } from "bun:test";

import { COMMIT, NOW, README, fixture, installCleanup, json, sessionCookie } from "./fixtures";

installCleanup();

describe("repository routes", () => {
  async function signedIn(app: Awaited<ReturnType<typeof fixture>>["app"]): Promise<string> {
    return sessionCookie(app);
  }

  test("the console view keeps the list beside the record", async () => {
    const { app } = await fixture();

    const cookie = await sessionCookie(app);

    await app.request("/acme/widgets/issues", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ title: "A bug", body: "It broke." }).toString(),
    });

    const page = await (await app.request("/acme/widgets/issues", { headers: { cookie } })).text();

    // Three panes and a status line, all on one screen, and the record pane is wide enough
    // to read the conversation in. `console--views` is 0097's one shell for four views; it
    // keeps `console--thread` for the rail's disclosure.
    expect(page).toMatch(/class="console console--thread console--views"/);
    expect(page).toContain('class="con__thread"');
    expect(page).toContain('class="console-rail"');
    expect(page).toContain('class="console-side"');
    expect(page).toContain('class="console-foot"');
    // Below 1180 the rail is hidden; the checkbox and the bar's label are the only way to
    // it without a script. The checkbox must be the rail's previous sibling, and the label
    // names it by id, because the label sits in the bar.
    const filters = page.indexOf('id="console-filters"');
    const rail = page.indexOf('class="console-rail"');
    const label = page.indexOf('for="console-filters"');
    expect(filters).toBeGreaterThan(-1);
    expect(filters).toBeLessThan(rail);
    expect(label).toBeGreaterThan(rail);
    expect(page).toContain('<label class="filter-toggle" for="console-filters">');
    expect(page).toContain('class="filter-toggle__closed">Filters<');
    expect(page).toContain('class="filter-toggle__open">Hide filters<');
    // The list is still there while the record is open, and one row is the selection. A row
    // is a selection rather than a location, so the framework marks it `true` (README,
    // Accessibility; the mock does the same) — and its wash applies to both values.
    expect(page).toContain('class="crow"');
    expect(page).toMatch(/class="crow"[^>]*aria-current="true"/);
    // The right pane is the record itself, not a preview of the list.
    expect(page).toContain("It broke.");
    // Console is the only rendering: the page/view switch must not come back.
    expect(page).not.toContain('data-view-choice="console"');
    expect(page).not.toContain("?view=console");
  });

  test("a record's own address lands on the console with that record selected", async () => {
    const { app, store } = await fixture();
    const cookie = await signedIn(app);

    await store.repo("acme/widgets").pulls.put(
      {
        id: "7",
        version: 1,
        number: 7,
        title: "Change",
        body: "",
        state: "open",
        draft: false,
        author: { sub: "user-1", login: "octocat" },
        headRef: "feature",
        headSha: COMMIT,
        baseRef: "main",
        baseSha: COMMIT,
        createdAt: NOW,
        updatedAt: NOW,
      },
      0,
    );
    await app.request("/acme/widgets/issues", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ title: "A bug" }).toString(),
    });

    // One rendering per record: the old page URLs are 303s into the console selection, so
    // a bookmark, a `gh`-printed URL and a notification all land on the same page.
    const issue = await app.request("/acme/widgets/issues/1", {
      headers: { cookie },
      redirect: "manual",
    });
    expect(issue.status).toBe(303);
    expect(issue.headers.get("location")).toBe("/acme/widgets/issues?selected=1");

    const pull = await app.request("/acme/widgets/pull/7", {
      headers: { cookie },
      redirect: "manual",
    });
    expect(pull.status).toBe(303);
    expect(pull.headers.get("location")).toBe("/acme/widgets/pulls?selected=7");

    // And the console draws the selected record, not an empty pane.
    const marked = await (
      await app.request("/acme/widgets/pulls?selected=7", { headers: { cookie } })
    ).text();
    expect(marked).toMatch(/class="crow"[^>]*aria-current="true"/);
    expect(marked).toContain("<code>feature</code> into <code>main</code>");
  });

  test("a merged pull reads as merged, not as an ordinary close", async () => {
    const { app, store } = await fixture();
    const cookie = await signedIn(app);

    // The API reports a merged pull as closed plus `merged: true`; the console's one
    // rendering still has the word and the merge commit for it.
    await store.repo("acme/widgets").pulls.put(
      {
        id: "5",
        version: 1,
        number: 5,
        title: "Merged already",
        body: "",
        state: "merged",
        draft: false,
        author: { sub: "user-1", login: "octocat" },
        headRef: "feature",
        headSha: COMMIT,
        baseRef: "main",
        baseSha: COMMIT,
        createdAt: NOW,
        updatedAt: NOW,
        mergedBy: { sub: "user-1", login: "octocat" },
        mergedAt: NOW,
        mergeCommit: COMMIT,
      },
      0,
    );

    const page = await (
      await app.request("/acme/widgets/pulls?selected=5&state=closed", { headers: { cookie } })
    ).text();
    expect(page).toContain('class="pill pill--merged"');
    expect(page).toContain("Merged as <code>aaaaaaa</code> by octocat.");
    expect(page).not.toContain("This pull request is closed.");
    // A merged pull offers no merge button: it already happened.
    expect(page).not.toContain("Squash and merge");
  });

  test("the console counts both states and reveals rows in pages", async () => {
    const { app, request } = await fixture();
    const base = "/api/v3/repos/acme/widgets";

    for (let index = 1; index <= 12; index += 1) {
      await request(`${base}/issues`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ title: `Issue ${index}` }),
      });
    }
    await request(`${base}/issues/12`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ state: "closed" }),
    });

    const cookie = await sessionCookie(app);

    const first = await (await app.request("/acme/widgets/issues", { headers: { cookie } })).text();
    expect(first).toContain("Showing 10 of 11 open issues");
    expect(first).toContain("Load more");
    // The closed row is not in the open list, but the rail still counts it.
    expect(first).toMatch(/Closed[\s\S]*?<span class="n">1<\/span>/);

    const all = await (
      await app.request("/acme/widgets/issues?limit=20", { headers: { cookie } })
    ).text();
    expect(all).toContain("Showing 11 of 11 open issues");
    expect(all).not.toContain("Load more");
  });

  test("the facts rail sets the complete label and assignee sets", async () => {
    const { app, request } = await fixture();
    const base = "/api/v3/repos/acme/widgets";

    for (const name of ["bug", "ui"]) {
      await request(`${base}/labels`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name, color: "d73a4a" }),
      });
    }
    await request(`${base}/issues`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "A bug" }),
    });

    const cookie = await signedIn(app);
    const post = (path: string, body: string) =>
      app.request(path, {
        method: "POST",
        headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
        body,
        redirect: "manual",
      });

    const labelsBody = new URLSearchParams();
    labelsBody.append("labels", "bug");
    labelsBody.append("labels", "ui");
    expect((await post("/acme/widgets/issues/1/labels", labelsBody.toString())).status).toBe(303);
    let issue = await json<{
      labels: Array<{ name: string }>;
      assignees: Array<{ login: string }>;
    }>(await request(`${base}/issues/1`));
    expect(issue.labels.map((label) => label.name).sort()).toEqual(["bug", "ui"]);

    // Unchecking every box submits no labels field; the route must clear the set.
    expect((await post("/acme/widgets/issues/1/labels", "")).status).toBe(303);
    issue = await json<typeof issue>(await request(`${base}/issues/1`));
    expect(issue.labels).toEqual([]);

    expect((await post("/acme/widgets/issues/1/assignees", "assignees=octocat")).status).toBe(303);
    issue = await json<typeof issue>(await request(`${base}/issues/1`));
    expect(issue.assignees.map((assignee) => assignee.login)).toEqual(["octocat"]);

    expect((await post("/acme/widgets/issues/1/assignees", "")).status).toBe(303);
    issue = await json<typeof issue>(await request(`${base}/issues/1`));
    expect(issue.assignees).toEqual([]);

    // The console pane is the one place the complete sets are set, and its forms return
    // to the pane they were posted from.
    const page = await (
      await app.request("/acme/widgets/issues?selected=1", { headers: { cookie } })
    ).text();
    expect(page).toContain('class="facts-picker"');
    expect(page).toContain('action="/acme/widgets/issues/1/labels"');
    expect(page).toContain('action="/acme/widgets/issues/1/assignees"');
    expect(page).toContain('name="return_to" value="/acme/widgets/issues?selected=1"');
    expect(page).not.toContain('id="issue-labels"');
  });

  test("markdown preview uses the comment renderer and sanitizer", async () => {
    const { app } = await fixture();
    const response = await app.request("/markdown/preview", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        text: "**bold**\n\n> quoted\n\n<script>alert(1)</script>",
      }),
    });
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain("<strong>bold</strong>");
    // `>` is Markdown syntax, not a tag opener.
    expect(html).toContain("<blockquote>");
    // Raw HTML is escaped before Markdown runs, so no tag reaches the preview.
    expect(html).not.toContain("<script");
  });

  test("the pull request console renders without a selection", async () => {
    const { app } = await fixture();
    const page = await app.request("/acme/widgets/pulls");
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toMatch(/class="console console--thread"/);
    expect(html).toContain("No pull requests match this view.");
  });
});
