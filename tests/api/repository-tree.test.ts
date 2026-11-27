import { describe, expect, test } from "bun:test";

import { COMMIT, NOW, README, fixture, installCleanup, json, sessionCookie } from "./fixtures";

installCleanup();

describe("repository routes", () => {
  async function signedIn(app: Awaited<ReturnType<typeof fixture>>["app"]): Promise<string> {
    return sessionCookie(app);
  }

  test("the uploader commits every chosen file in one commit", async () => {
    const { app } = await fixture();
    const cookie = await signedIn(app);

    const page = await app.request("/acme/widgets/upload/main/docs", {
      headers: { cookie },
    });
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain('enctype="multipart/form-data"');
    expect(html).toContain('name="files"');
    expect(html).toContain("/acme/widgets/upload/main/docs");

    const body = new FormData();
    body.set("message", "feat: add diagrams");
    body.set("files", new File(["one"], "a.png"));
    body.set("files", new File(["two"], "b.png"));
    const uploaded = await app.request("/acme/widgets/upload/main/docs", {
      method: "POST",
      headers: { cookie },
      body,
      redirect: "manual",
    });
    expect(uploaded.status).toBe(303);
    expect(uploaded.headers.get("location")).toBe("/acme/widgets/tree/main/docs");

    const none = await app.request("/acme/widgets/upload/main/docs", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ message: "feat: add" }).toString(),
    });
    expect(none.status).toBe(422);
    expect(await none.text()).toContain("Choose at least one file.");
  });

  test("a branch whose name contains a slash can be browsed and edited", async () => {
    const { app } = await fixture();
    const cookie = await signedIn(app);
    const created = await app.request("/api/v3/repos/acme/widgets/git/refs", {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ ref: "refs/heads/edit/octocat-1", sha: COMMIT }),
    });
    expect(created.status).toBe(201);

    // The ref and the path are both slash-separated, so the split has to come from the
    // repository's own refs rather than from the shape of the URL.
    const blob = await app.request("/acme/widgets/blob/edit/octocat-1/README.md");
    expect(blob.status).toBe(200);
    expect(await blob.text()).toContain("README.md");

    const tree = await app.request("/acme/widgets/tree/edit/octocat-1/src");
    expect(tree.status).toBe(200);

    const raw = await app.request("/acme/widgets/raw/edit/octocat-1/README.md");
    expect(raw.status).toBe(200);

    const history = await app.request("/acme/widgets/commits/edit/octocat-1");
    expect(history.status).toBe(200);
    expect(await history.text()).toContain("Commits on edit/octocat-1");

    const editor = await app.request("/acme/widgets/edit/edit/octocat-1/README.md", {
      headers: { cookie },
    });
    expect(editor.status).toBe(200);
    expect(await editor.text()).toContain('value="README.md"');
  });

  test("an upload to a protected branch proposes a pull request", async () => {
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

    const page = await app.request("/acme/widgets/upload/main", { headers: { cookie } });
    const html = await page.text();
    expect(html).toContain("Propose files");
    expect(html).toContain("pull request against main");

    const body = new FormData();
    body.set("message", "feat: add a diagram");
    body.set("files", new File(["png"], "diagram.png"));
    body.set("propose", "1");
    const proposed = await app.request("/acme/widgets/upload/main", {
      method: "POST",
      headers: { cookie },
      body,
      redirect: "manual",
    });
    expect(proposed.status).toBe(303);
    expect(proposed.headers.get("location")).toBe("/acme/widgets/compare/main...upload/octocat-1");
  });

  test("blame stays in the console instead of becoming a page", async () => {
    const { app } = await fixture();
    const page = await app.request("/acme/widgets/blame/main/README.md");
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toMatch(/class="console(?: console--wide)?"/);
    expect(html).toContain("code--blame");
    expect(html).toContain("blame__who");
  });

  test("a directory opens in the console, with the tree expanded to it", async () => {
    const { app } = await fixture();
    const page = await app.request("/acme/widgets/tree/main/src");
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toMatch(/class="console(?: console--wide)?"/);
    // The rail is the ref's tree: the root's children, then the open directory's.
    expect(html).toContain('href="/acme/widgets/tree/main/src" aria-current="page"');
    expect(html).toContain('href="/acme/widgets/blob/main/src/index.ts"');
    // The middle pane is a listing of the directory, in the console's own row shape.
    expect(html).toContain('class="crow crow--file"');
    expect(html).toContain("index.ts");
    // The bar is where you are, not what the masthead already says: the repository's name
    // appeared here twice, once in the pill above.
    expect(html).toContain('aria-label="Directory src"');
    expect(html).toMatch(/<h1[^>]*aria-label="Directory src"[^>]*>\s*src\/<\/h1>/);
    expect(html).not.toMatch(/<h1[^>]*>\s*widgets\/src<\/h1>/);
  });

  test("the tree's root bar is the root, not the repository's name", async () => {
    const { app } = await fixture();
    const html = await (await app.request("/acme/widgets/tree/main")).text();
    expect(html).toContain('aria-label="Repository root"');
    expect(html).not.toMatch(/<h1[^>]*>\s*widgets\s*<\/h1>/);
  });

  test("a file inside a directory keeps the tree expanded to that file", async () => {
    const { app } = await fixture();
    const page = await app.request("/acme/widgets/blob/main/src/index.ts");
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain('class="code__line"');
    expect(html).toContain('href="/acme/widgets/tree/main/src"');
    expect(html).toContain('href="/acme/widgets/blob/main/src/index.ts" aria-current="page"');
  });

  test("a truncated tree says so, in the listing and in the rail", async () => {
    const { app } = await fixture({ truncatedTree: true });

    // The rail's root level is the answer that stopped, so the rail is where the missing
    // rows would have been and where the fact belongs. The `src` listing itself was read
    // from its own tree and is complete.
    const nested = await app.request("/acme/widgets/tree/main/src");
    expect(nested.status).toBe(200);
    const nestedHtml = await nested.text();
    expect(nestedHtml).toContain("too large to list in full");

    // The root's own listing is the truncated one, so the pane states it instead of
    // printing a count it would be guessing.
    const root = await app.request("/acme/widgets/tree/main");
    expect(root.status).toBe(200);
    expect(await root.text()).toContain("notice--warn");

    const overview = await app.request("/acme/widgets");
    expect(overview.status).toBe(200);
    expect(await overview.text()).toContain("too large to list in full");
  });

  test("a whole tree reports the paths it holds and no size it never measured", async () => {
    const { request } = await fixture();
    const tree = await json(await request("/api/v3/repos/acme/widgets/git/trees/main?recursive=1"));
    const blob = tree.tree.find((entry: { path: string }) => entry.path === "README.md");
    // Enroute's tree entries carry a path, a kind and a sha; a `size` here would be a
    // number nobody counted.
    expect(blob).not.toHaveProperty("size");
    expect(tree.truncated).toBe(false);
  });

  test("the stylesheet URL is the content hash, not a number", async () => {
    const { app } = await fixture();
    const home = await (await app.request("/repositories")).text();
    const version = home.match(/app\.css\?v=([a-f0-9]{10})/)?.[1];
    expect(version).toBeTruthy();
    const css = await app.request(`/assets/app.css?v=${version}`);
    expect(css.headers.get("etag")).toBe(`"${version}"`);
    // A change to the file changes the URL, so a browser cannot keep the old rules.
    expect(await css.text()).toContain(".console");
  });

  test("the favicon is served and linked", async () => {
    const { app } = await fixture();
    const icon = await app.request("/assets/favicon.svg");
    expect(icon.status).toBe(200);
    expect(icon.headers.get("content-type")).toBe("image/svg+xml");
    expect(await icon.text()).toContain("#ffe629");
    const home = await (await app.request("/repositories")).text();
    expect(home).toContain('rel="icon" href="/assets/favicon.svg"');
  });

  test("every page carries the command palette", async () => {
    const { app } = await fixture();
    const home = await app.request("/repositories");
    const html = await home.text();
    expect(html).toContain('id="command-palette"');
    expect(html).toMatch(/class="[^"]*palette-open/);
    // The shortcut hint, so the affordance explains itself without a tooltip.
    expect(html).toContain("Ctrl K");
  });

  test("the pull request files page renders each patch", async () => {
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

    const files = await app.request("/acme/widgets/pull/1/files", { headers: { cookie } });
    expect(files.status).toBe(200);
    const page = await files.text();
    expect(page).toContain("Changed files");
    expect(page).toContain("README.md");
    expect(page).toContain('class="diffhead"');
    // A new file: the hunk header keeps its own text and takes no tint.
    expect(page).toContain("@@ -0,0 +1,1 @@");
    // Its one added line has a blank old number, the first new number, and its text.
    expect(page).toContain(
      '<div class="diffline diffline--add"><span></span><span>1</span><code># widgets</code></div>',
    );
    expect(page).toContain("+1");
  });
});
