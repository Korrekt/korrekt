import { describe, expect, test } from "bun:test";

import { COMMIT, FEATURE, NOW, README, fixture, installCleanup, sessionCookie } from "./fixtures";

installCleanup();

describe("repository routes", () => {
  async function signedIn(app: Awaited<ReturnType<typeof fixture>>["app"]): Promise<string> {
    return sessionCookie(app);
  }

  test("the repository name is the only h1, and the README heading steps below it", async () => {
    const { app } = await fixture();
    const cookie = await signedIn(app);

    const page = await (await app.request("/acme/widgets", { headers: { cookie } })).text();
    // A second h1 in the README made the content outrank the repository it sits in.
    expect(page.match(/<h1\b/g) ?? []).toHaveLength(1);
    // The tree names the file's kind; it is not a column of identical generic bytes.
    expect(page).toContain('data-file-icon="readme"');
    expect(page).toContain('data-file-icon="folder-src"');
    // The name is a crumb — owner / repository — as the framework's page head draws it
    // (0065), so the heading is the whole path and the repository is its leaf.
    expect(page).toMatch(/<h1 class="crumbs crumbs--lg">.*<span>widgets<\/span><\/h1>/);
    expect(page).toContain("<h2>widgets</h2>");
  });

  test("the repository keeps its facts column and puts clone beside star", async () => {
    const { app } = await fixture();
    const cookie = await signedIn(app);

    const page = await (await app.request("/acme/widgets", { headers: { cookie } })).text();
    expect(page).toContain('class="desk desk--two row-gap-lg"');
    expect(page).toContain('class="desk__facts facts"');
    expect(page).toContain('class="menu"');
    expect(page).toContain('<summary class="menu__trigger btn">');
    expect(page).toContain("Clone");
  });

  test("`/actions` answers exactly as `/runs` does", async () => {
    const { app, store } = await fixture();
    const cookie = await signedIn(app);

    await store.repo("acme/widgets").runs.put(
      {
        id: "run-1",
        version: 1,
        repo: "acme/widgets",
        number: 1,
        sha: COMMIT,
        ref: "refs/heads/main",
        event: "workflow_dispatch",
        status: "queued",
        createdAt: NOW,
        createdBy: "octocat",
        jobCount: 0,
      },
      0,
    );

    const list = await app.request("/acme/widgets/actions", { headers: { cookie } });
    const runs = await app.request("/acme/widgets/runs", { headers: { cookie } });
    expect(list.status).toBe(200);
    // The only difference is the header's "back to this page after a theme change".
    expect((await list.text()).replaceAll("/acme/widgets/actions", "/acme/widgets/runs")).toBe(
      await runs.text(),
    );

    const detail = await app.request("/acme/widgets/actions/1", { headers: { cookie } });
    expect(detail.status).toBe(200);
    expect(await detail.text()).toContain("Run #1");
  });

  test("bare `/compare` is a ref picker, and a chosen head redirects to the canonical URL", async () => {
    const { app } = await fixture();
    const cookie = await signedIn(app);

    const bare = await app.request("/acme/widgets/compare", { headers: { cookie } });
    expect(bare.status).toBe(200);
    const page = await bare.text();
    expect(page).toContain("Comparing changes");
    expect(page).toContain("Choose a branch");
    expect(page).toContain('name="head"');
    // The old behaviour answered a 404 with a sentence about needing two refs.
    expect(page).not.toContain("A comparison needs two refs");

    const chosen = await app.request("/acme/widgets/compare?base=main&head=feature", {
      headers: { cookie },
      redirect: "manual",
    });
    expect(chosen.status).toBe(303);
    expect(chosen.headers.get("location")).toBe("/acme/widgets/compare/main...feature");
  });

  test("a compare renders the patch, not only the file count", async () => {
    const { app } = await fixture({ refs: { "refs/heads/feature": FEATURE } });
    const cookie = await signedIn(app);

    const response = await app.request("/acme/widgets/compare/main...feature", {
      headers: { cookie },
    });
    expect(response.status).toBe(200);
    const page = await response.text();

    expect(page).toContain("Files changed");
    expect(page).toContain("README.md");
    // The same renderer the commit page uses: a file head and numbered lines.
    expect(page).toContain('class="diffhead"');
    expect(page).toContain('class="diffline');
  });

  test("pull requests and issues share one console list design", async () => {
    const { app, store } = await fixture();
    const cookie = await signedIn(app);

    await store.repo("acme/widgets").pulls.put(
      {
        id: "1",
        version: 1,
        number: 1,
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

    const pulls = await (await app.request("/acme/widgets/pulls", { headers: { cookie } })).text();
    const issues = await (
      await app.request("/acme/widgets/issues", { headers: { cookie } })
    ).text();

    // Both lists are the framework's console rows: one list design, not two.
    expect(pulls).toContain('class="crow"');
    expect(issues).toContain('class="crow"');
    expect(pulls).not.toContain('class="list__row"');
    expect(issues).not.toContain('class="list__row"');
    // Both link the record, and both name the branch pair, which is the one thing a pull
    // row carries that an issue row cannot.
    expect(pulls).toContain('href="/acme/widgets/pulls?selected=1"');
    expect(pulls).toContain("<code>feature</code> into <code>main</code>");
  });

  test("the foot names the record and counts the list once", async () => {
    const { app, store } = await fixture();
    const cookie = await signedIn(app);

    await store.repo("acme/widgets").issues.put(
      {
        id: "1",
        version: 1,
        number: 1,
        title: "A bug that is already closed",
        body: "",
        state: "closed",
        locked: false,
        author: { sub: "user-1", login: "octocat" },
        assignees: [],
        labels: [],
        commentCount: 0,
        createdAt: NOW,
        updatedAt: NOW,
      },
      0,
    );

    const page = await (
      await app.request("/acme/widgets/issues?selected=1", { headers: { cookie } })
    ).text();
    // The list holds the open issues; #1 is not among them. "of 0" or "of 24" would be a
    // claim about a list the record is not in.
    expect(page).toContain("<b>#1</b> selected</span>");
    expect(page).not.toContain("<b>#1</b> selected of");
  });

  test("a row's age is compact, and the exact moment survives in the title", async () => {
    const { app, store } = await fixture();
    const cookie = await signedIn(app);

    const thirteenHoursAgo = Math.floor(Date.now() / 1000) - 13 * 3600;
    await store.repo("acme/widgets").issues.put(
      {
        id: "1",
        version: 1,
        number: 1,
        title: "A bug from earlier",
        body: "",
        state: "open",
        locked: false,
        author: { sub: "user-1", login: "octocat" },
        assignees: [],
        labels: [],
        commentCount: 0,
        createdAt: thirteenHoursAgo,
        updatedAt: thirteenHoursAgo,
      },
      0,
    );

    const page = await (await app.request("/acme/widgets/issues", { headers: { cookie } })).text();
    // "13 hours ago" is ~65px of a 36px row, taken from the title. The pane keeps the
    // sentence form, so the assertion is scoped to the row's byline.
    expect(page).toMatch(
      /crow-byline"> · octocat · <time datetime="[^"]+" title="[^"]+">13h<\/time>/,
    );
    // The row is still a timestamp: the instant is the title, readable on hover.
    expect(page).toContain(">13 hours ago</time>");
  });

  test("a selection that names no record is a 404, not an empty pane", async () => {
    const { app } = await fixture();
    const cookie = await signedIn(app);

    // The list is empty, so there is no record to fall back to either.
    for (const path of [
      "/acme/widgets/issues?selected=9999",
      "/acme/widgets/pulls?selected=9999",
    ]) {
      const response = await app.request(path, { headers: { cookie } });
      expect(response.status).toBe(404);
      const page = await response.text();
      expect(page).toContain("does not exist");
      // The address claimed a selection; the page must not claim it was shown.
      expect(page).not.toContain("No record is selected");
    }

    // No selection at all is a fine empty console.
    const empty = await app.request("/acme/widgets/issues", { headers: { cookie } });
    expect(empty.status).toBe(200);
  });
});
