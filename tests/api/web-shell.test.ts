import { describe, expect, test } from "bun:test";

import { fixture, installCleanup, json, sessionCookie } from "./fixtures";

installCleanup();

describe("error pages carry the status they claim", () => {
  test("a missing repository, issue and path are 404s, not successes", async () => {
    const { app } = await fixture();
    const cases = [
      "/acme/missing",
      "/acme/widgets/blob/main/nope.txt",
      "/acme/widgets/commits/deadbeef",
    ];
    for (const path of cases) {
      const response = await app.request(path);
      expect({ path, status: response.status }).toEqual({ path, status: 404 });
    }
  });
});

describe("a typed address", () => {
  test("/{login} is the profile, and a group with the same key does not shadow it", async () => {
    const { app, store } = await fixture();

    // A person's landing page is their profile: /octocat and /users/octocat are the
    // same answer, which is the address people actually type.
    const profile = await app.request("/octocat");
    expect(profile.status).toBe(200);
    const markup = await profile.text();
    expect(markup).toContain("@octocat");
    expect(markup).toContain("Repositories");

    // Groups are derived from claims, so a group and a person can share a key. The
    // group lives under /groups; the typed address stays the person.
    await store.groups.put(
      {
        id: "octocat",
        key: "octocat",
        name: "Octo Cat (group)",
        description: "",
        version: 1,
      } as never,
      0,
    );
    const stillProfile = await app.request("/octocat", { redirect: "manual" });
    expect(stillProfile.status).toBe(200);
    expect(await stillProfile.text()).toContain("@octocat");
  });
});

describe("the footer", () => {
  test("links the six things a person looks for, and the destination pages answer", async () => {
    const { app } = await fixture();
    const home = await (await app.request("/repositories")).text();

    expect(home).toContain('aria-label="Site"');
    for (const label of ["Terms", "Security", "Status", "Docs", "Contact"]) {
      expect(home).toContain(`>${label}<`);
    }
    expect(home).toContain('href="https://gitkorrekt.com"');
    // The footer is navigation, not decoration: every entry must resolve.
    expect(home).toContain('href="/terms"');
    expect(home).toContain('href="/security"');
    expect(home).toContain('href="/status"');

    for (const path of ["/terms", "/security", "/status"]) {
      const page = await app.request(path);
      expect({ path, status: page.status }).toEqual({ path, status: 200 });
    }

    // Public on purpose: deciding whether to trust an instance should not need an account.
    const anonymous = await app.request("/security", { redirect: "manual" });
    expect(anonymous.status).toBe(200);
    const status = await (await app.request("/status")).text();
    expect(status).toContain("Operational");
  });
});

describe("header and creation entry points", () => {
  async function signIn(
    app: Awaited<ReturnType<typeof fixture>>["app"],
    groups = "korrekt:acme:write",
  ) {
    return sessionCookie(app, { groups: groups.split(",").filter(Boolean) });
  }

  test("the header offers a menu of things to create, not one link", async () => {
    const { app } = await fixture();
    const cookie = await sessionCookie(app);
    const markup = await (await app.request("/repositories", { headers: { cookie } })).text();

    expect(markup).toContain('class="menu"');
    expect(markup).toContain('href="/new"');
    expect(markup).toContain('href="/new/issue"');
    expect(markup).toContain('href="/groups/new"');
    // The bell is an icon, so its name has to come from somewhere else.
    expect(markup).toContain('href="/notifications"');
    expect(markup).toContain("Notifications");
  });

  test("the account menu is five places, then Admin for an administrator, then Sign out", async () => {
    const { app } = await fixture();
    const accountMenu = (markup: string) => {
      const start = markup.indexOf('class="menu__trigger me avatar-btn"');
      expect(start).toBeGreaterThan(-1);
      return markup.slice(start, markup.indexOf("</details>", start));
    };
    const labelsOf = (menu: string) =>
      [...menu.matchAll(/class="menu__item"[^>]*>([^<]*)</g)].map((match) => match[1] ?? "");
    const groupsOf = (menu: string) => (menu.match(/class="menu__group"/g) ?? []).length;

    const member = await sessionCookie(app);
    const menu = accountMenu(
      await (await app.request("/repositories", { headers: { cookie: member } })).text(),
    );

    expect(labelsOf(menu)).toEqual([
      "Profile",
      "Repositories",
      "Stars",
      "Groups",
      "Settings",
      "Sign out",
    ]);
    expect(menu).toContain('href="/stars"');
    expect(menu).toContain('href="/repositories"');
    // Two groups: the account's places and the form posts. A separator with nothing
    // after it would be a rule drawn for an administrator who is not there.
    expect(groupsOf(menu)).toBe(2);

    const admin = await sessionCookie(app, { groups: ["korrekt:admin"] });
    const adminMenu = accountMenu(
      await (await app.request("/repositories", { headers: { cookie: admin } })).text(),
    );
    expect(labelsOf(adminMenu)).toEqual([
      "Profile",
      "Repositories",
      "Stars",
      "Groups",
      "Settings",
      "Admin",
      "Sign out",
    ]);
    expect(groupsOf(adminMenu)).toBe(3);
  });

  test("new issue lists only repositories the viewer may write to", async () => {
    const { app, request } = await fixture();
    const cookie = await sessionCookie(app);

    const page = await app.request("/new/issue", { headers: { cookie } });
    const markup = await page.text();
    expect(markup).toContain("acme/widgets");
    expect(markup).toContain("/acme/widgets/issues/new");

    // An archived repository is read-only, so it is listed as left out instead.
    const patched = await request("/api/v3/repos/acme/widgets", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ archived: true }),
    });
    expect(patched.status).toBe(200);
    const after = await (await app.request("/new/issue", { headers: { cookie } })).text();
    expect(after).not.toContain("/acme/widgets/issues/new");
    expect(after).toContain("archived");
  });

  test("new issue needs a session", async () => {
    const { app } = await fixture();
    const anonymous = await app.request("/new/issue", { redirect: "manual" });
    expect(anonymous.status).toBe(303);
    expect(anonymous.headers.get("location")).toBe("/login");
  });

  test("new group is a page, and only an administrator gets the form", async () => {
    const { app } = await fixture();
    const admin = await signIn(app, "korrekt:admin");
    const form = await (await app.request("/groups/new", { headers: { cookie: admin } })).text();
    expect(form).toContain("Create group");
    expect(form).toContain('name="key"');

    const writer = await signIn(app, "korrekt:acme:write");
    const refused = await (
      await app.request("/groups/new", { headers: { cookie: writer } })
    ).text();
    expect(refused).not.toContain("Create group");
    expect(refused).toContain("administrator");

    // The list page points at the page rather than carrying a second copy of the form.
    const groups = await (await app.request("/groups", { headers: { cookie: admin } })).text();
    expect(groups).toContain('href="/groups/new"');
    expect(groups).not.toContain('name="key"');
  });
});
