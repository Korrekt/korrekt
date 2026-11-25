import { afterEach, describe, expect, test } from "bun:test";
import { MAIN, cleanup, commit, fixture } from "./fixtures";

afterEach(cleanup);

describe("refs in the browser", () => {
  test("the compare page shows the commits and files between two refs", async () => {
    const { app, signIn } = fixture();
    const cookie = await signIn(["korrekt:acme:write"]);

    const response = await app.request("/acme/widgets/compare/main...feature", {
      headers: { cookie },
    });
    expect(response.status).toBe(200);
    const page = await response.text();
    expect(page).toContain("Draw the widget");
    expect(page).toContain("Add the widget table");
    // The base commit is where the branch left off, so it is not part of the comparison.
    expect(page).not.toContain("Initial commit");
    expect(page).toContain("src/widget.ts");
    expect(page).toContain("Compare &amp; pull request");
    expect(page).toContain('name="base" value="main"');
    expect(page).toContain('name="head" value="feature"');
  });

  test("a delete protection blocks is refused with the reason, not silently performed", async () => {
    const { app, refs, signIn, store } = fixture();
    const cookie = await signIn(["korrekt:acme:write"]);

    store.repo("acme/widgets").protections.put(
      {
        id: "refs/heads/feature",
        pattern: "refs/heads/feature",
        allowDirectPush: false,
        blockForce: true,
        blockDelete: true,
        requiredApprovals: 1,
        dismissStale: true,
        requireUpToDate: true,
        version: 1,
      },
      0,
    );

    // The list says the branch is protected before anyone reaches the delete page.
    const listed = await app.request("/acme/widgets/branches", { headers: { cookie } });
    expect(await listed.text()).toContain("Protected");

    const deleted = await app.request("/acme/widgets/branches/feature/delete", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: "confirm=1",
    });
    expect(deleted.status).toBe(422);
    expect(await deleted.text()).toContain("deletions are blocked");
    expect(refs.has("refs/heads/feature")).toBe(true);
  });

  test("creating a tag writes refs/tags, and deleting it asks first", async () => {
    const { app, refs, signIn } = fixture();
    const cookie = await signIn(["korrekt:acme:write"]);

    const created = await app.request("/acme/widgets/tags/new", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: "name=v1.0.0&source=main",
    });
    expect(created.status).toBe(303);
    expect(refs.get("refs/tags/v1.0.0")).toBe(MAIN);

    const deleted = await app.request("/acme/widgets/tags/v1.0.0/delete", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: "confirm=1",
    });
    expect(deleted.status).toBe(303);
    expect(refs.has("refs/tags/v1.0.0")).toBe(false);
  });
});
