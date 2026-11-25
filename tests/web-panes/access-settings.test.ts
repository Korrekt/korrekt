import { describe, expect, test } from "bun:test";

import { fixture } from "./fixture";

describe("repository access settings (0077)", () => {
  function posted(cookie: string, body: Record<string, string>) {
    return {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", cookie },
      body: new URLSearchParams(body).toString(),
    };
  }

  test("the card lists the grants and offers the form", async () => {
    const { web, signedIn } = await fixture({
      collaborators: [
        { login: "alice", role_name: "write" },
        { login: "bob", role_name: "admin" },
      ],
    });
    const cookie = await signedIn();

    const page = await (
      await web.request("/acme/widgets/settings/access", { headers: { cookie } })
    ).text();

    expect(page).toContain("Collaborators");
    expect(page).toContain("alice");
    expect(page).toContain("Write");
    expect(page).toContain("bob");
    expect(page).toContain("Remove");
    expect(page).toContain('action="/acme/widgets/settings/access"');
    expect(page).toContain('action="/acme/widgets/settings/access/remove"');
  });

  test("adding and removing go through the API and come back to the card", async () => {
    const writes: Array<{ method: string; login: string; permission?: string }> = [];
    const { web, signedIn } = await fixture({ collaboratorWrites: writes });
    const cookie = await signedIn();

    const added = await web.request(
      "/acme/widgets/settings/access",
      posted(cookie, { login: "carol", role: "admin" }),
    );
    expect(added.status).toBe(303);
    expect(added.headers.get("location")).toBe("/acme/widgets/settings/access?status=added");

    const removed = await web.request(
      "/acme/widgets/settings/access/remove",
      posted(cookie, { login: "alice" }),
    );
    expect(removed.status).toBe(303);
    expect(removed.headers.get("location")).toBe("/acme/widgets/settings/access?status=removed");

    expect(writes).toEqual([
      { method: "PUT", login: "carol", permission: "admin" },
      { method: "DELETE", login: "alice" },
    ]);
  });

  test("a writer who does not administer is refused the page and the action", async () => {
    const { web, signedIn } = await fixture({
      repo: { permissions: { admin: false, push: true, pull: true } },
    });
    const cookie = await signedIn();

    const page = await web.request("/acme/widgets/settings/access", { headers: { cookie } });
    expect(page.status).toBe(403);

    const added = await web.request(
      "/acme/widgets/settings/access",
      posted(cookie, { login: "carol", role: "write" }),
    );
    expect(added.status).toBe(403);
  });
});
