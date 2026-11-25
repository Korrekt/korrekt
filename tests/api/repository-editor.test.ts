import { describe, expect, test } from "bun:test";

import { COMMIT, README, fixture, installCleanup, json, sessionCookie } from "./fixtures";

installCleanup();

describe("repository routes", () => {
  async function signedIn(app: Awaited<ReturnType<typeof fixture>>["app"]): Promise<string> {
    return sessionCookie(app);
  }

  test("the console view applies to a file as well", async () => {
    const { app } = await fixture();
    const page = await app.request("/acme/widgets/blob/main/README.md");
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toMatch(/class="console(?: console--wide)?"/);
    expect(html).toContain('class="console-rail"');
    expect(html).toContain('class="code__line"');
    expect(html).toContain("README.md");
  });

  test("a ref's history and one commit are console views", async () => {
    const { app } = await fixture();
    const cookie = await signedIn(app);

    const history = await (
      await app.request("/acme/widgets/commits/main", { headers: { cookie } })
    ).text();
    expect(history).toMatch(/class="console(?: console--wide)?"/);
    expect(history).toContain('class="console-rail"');
    expect(history).toContain('class="crow"');
    expect(history).toContain("Initial commit");

    const commit = await (
      await app.request(`/acme/widgets/commit/${COMMIT}`, { headers: { cookie } })
    ).text();
    expect(commit).toMatch(/class="console(?: console--wide)?"/);
    expect(commit).toContain('class="commit-view"');
    expect(commit).toContain("Files changed");
  });

  test("the editor commits a file, and proposes on a protected branch", async () => {
    const { app, store } = await fixture();
    const cookie = await signedIn(app);
    const form = (extra: Record<string, string> = {}) =>
      new URLSearchParams({
        message: "docs: say more",
        content: "# widgets\nmore\n",
        sha: README,
        ...extra,
      }).toString();

    const page = await app.request("/acme/widgets/edit/main/README.md", {
      headers: { cookie },
    });
    expect(page.status).toBe(200);
    const html = await page.text();
    // A Markdown file opens in the editor that can preview it; the framework's bar and
    // Write/Preview pair are what the card asks for, and the plain textarea is for text.
    // The script tag names the selector on every page, so the element is what is asserted.
    expect(html).toContain('class="md-editor"');
    expect(html).toContain('data-md-mode="write"');
    expect(html).toContain('data-md-mode="preview"');
    expect(html).not.toContain('class="editor__text"');
    expect(html).toContain("Commit changes");

    // A source file keeps the code textarea: a bold button over TypeScript is a tool that
    // cannot do what it says.
    const source = await (
      await app.request("/acme/widgets/edit/main/src/index.ts", { headers: { cookie } })
    ).text();
    expect(source).toContain('class="editor__text"');
    expect(source).not.toContain('class="md-editor"');

    const direct = await app.request("/acme/widgets/edit/main/README.md", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: form(),
      redirect: "manual",
    });
    expect(direct.status).toBe(303);
    expect(direct.headers.get("location")).toBe("/acme/widgets/blob/main/README.md");

    await store.repo("acme/widgets").protections.put(
      {
        id: "refs/heads/main",
        pattern: "refs/heads/main",
        allowDirectPush: false,
        blockForce: true,
        blockDelete: true,
        requiredApprovals: 0,
        dismissStale: false,
        requireUpToDate: false,
        version: 1,
      },
      0,
    );

    const protectedPage = await (
      await app.request("/acme/widgets/edit/main/README.md", { headers: { cookie } })
    ).text();
    expect(protectedPage).toContain("Propose changes");

    const proposed = await app.request("/acme/widgets/edit/main/README.md", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: form({ mode: "propose" }),
      redirect: "manual",
    });
    expect(proposed.status).toBe(303);
    expect(proposed.headers.get("location")).toBe("/acme/widgets/compare/main...edit/octocat-1");
    // The proposal is a real branch, readable by the next request.
    const branches = await json(await app.request("/api/v3/repos/acme/widgets/branches"));
    expect(branches.map((branch: { name: string }) => branch.name)).toContain("edit/octocat-1");
  });

  test("the editor creates a new file at a path it is given", async () => {
    const { app } = await fixture();
    const cookie = await signedIn(app);

    const page = await app.request("/acme/widgets/new/main/docs/notes.md", {
      headers: { cookie },
    });
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain("New file");
    expect(html).toContain('value="docs/notes.md"');
    expect(html).toContain("Commit new file");

    const created = await app.request("/acme/widgets/new/main/docs/notes.md", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        message: "docs: add notes",
        content: "notes\n",
        path: "docs/notes.md",
      }).toString(),
      redirect: "manual",
    });
    expect(created.status).toBe(303);
    expect(created.headers.get("location")).toBe("/acme/widgets/blob/main/docs/notes.md");

    const nameless = await app.request("/acme/widgets/new/main", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        message: "docs: add",
        content: "x\n",
        path: "",
      }).toString(),
    });
    expect(nameless.status).toBe(422);
    expect(await nameless.text()).toContain("A file name is required.");
  });

  test("changing the file name in the editor renames the file", async () => {
    const { app } = await fixture();
    const cookie = await signedIn(app);

    const renamed = await app.request("/acme/widgets/edit/main/README.md", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        message: "docs: rename",
        content: "# widgets\n",
        sha: README,
        path: "NOTES.md",
      }).toString(),
      redirect: "manual",
    });
    expect(renamed.status).toBe(303);
    expect(renamed.headers.get("location")).toBe("/acme/widgets/blob/main/NOTES.md");
  });

  test("deleting a file asks first, then commits the removal", async () => {
    const { app } = await fixture();
    const cookie = await signedIn(app);

    const page = await app.request("/acme/widgets/delete/main/README.md", {
      headers: { cookie },
    });
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain("Delete README.md");
    expect(html).toContain('name="sha" value="' + README + '"');
    expect(html).toContain("Keep the file");

    const unconfirmed = await app.request("/acme/widgets/delete/main/README.md", {
      method: "POST",
      headers: {
        cookie,
        "content-type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({
        message: "docs: drop",
        sha: README,
      }).toString(),
    });
    expect(unconfirmed.status).toBe(422);

    const deleted = await app.request("/acme/widgets/delete/main/README.md", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        confirm: "1",
        message: "docs: drop",
        sha: README,
      }).toString(),
      redirect: "manual",
    });
    expect(deleted.status).toBe(303);
    expect(deleted.headers.get("location")).toBe("/acme/widgets/tree/main");
  });

  test("a protected branch proposes the deletion instead of refusing it", async () => {
    const { app, store } = await fixture();
    const cookie = await signedIn(app);
    await store.repo("acme/widgets").protections.put(
      {
        id: "refs/heads/main",
        pattern: "refs/heads/main",
        allowDirectPush: false,
        blockForce: true,
        blockDelete: true,
        requiredApprovals: 0,
        dismissStale: false,
        requireUpToDate: false,
        version: 1,
      },
      0,
    );

    const page = await app.request("/acme/widgets/delete/main/README.md", {
      headers: { cookie },
    });
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain("Propose deletion");
    expect(html).toContain("protected branch");

    const proposed = await app.request("/acme/widgets/delete/main/README.md", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        confirm: "1",
        message: "docs: drop the readme",
        sha: README,
        propose: "1",
      }).toString(),
      redirect: "manual",
    });
    expect(proposed.status).toBe(303);
    expect(proposed.headers.get("location")).toBe("/acme/widgets/compare/main...delete/octocat-1");
  });
});
