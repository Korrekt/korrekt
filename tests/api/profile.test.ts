import { describe, expect, test } from "bun:test";

import { NOW, fixture, installCleanup, json, sessionCookie } from "./fixtures";

installCleanup();

describe("profiles and appearance", () => {
  async function signIn(
    app: Awaited<ReturnType<typeof fixture>>["app"],
    groups = "korrekt:acme:write",
  ) {
    return sessionCookie(app, { groups: groups.split(",").filter(Boolean) });
  }

  test("saves a profile and shows it on the public page and in the API", async () => {
    const { app, request } = await fixture();
    const cookie = await sessionCookie(app);

    const saved = await app.request("/settings/profile", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        displayName: "Dana",
        bio: "Builds things",
        pronouns: "she/her",
        location: "Copenhagen",
        website: "https://example.com",
      }).toString(),
      redirect: "manual",
    });
    expect(saved.status).toBe(303);

    const page = await app.request("/users/octocat");
    const markup = await page.text();
    expect(markup).toContain("Dana");
    expect(markup).toContain("Builds things");
    expect(markup).toContain("she/her");
    expect(markup).toContain("Copenhagen");
    expect(markup).toContain("0 repositories");

    const owner = await app.request("/users/acme");
    expect(await owner.text()).toContain("acme/widgets");

    const api = await json(await request("/api/v3/users/octocat"));
    expect(api.name).toBe("Dana");
    expect(api.bio).toBe("Builds things");
    expect(api.blog).toBe("https://example.com");
    // A Promise in a payload serialises as {} — which a client reads as a broken
    // avatar rather than as an error, so this is asserted as a value, not a shape.
    expect(typeof api.avatar_url).toBe("string");
    expect(api.avatar_url).toContain("http");
  });

  test("a profile without a custom display name falls back to the login", async () => {
    const { app } = await fixture();
    const page = await app.request("/users/octocat");
    expect(page.status).toBe(200);
    expect(await page.text()).toContain("@octocat");
  });

  test("an unknown login is a 404, not a generated person", async () => {
    const { app } = await fixture();

    const api = await app.request("/api/v3/users/nobody-here");
    expect(api.status).toBe(404);

    for (const path of ["/users/nobody-here", "/nobody-here"]) {
      const response = await app.request(path);
      expect(response.status).toBe(404);
      const page = await response.text();
      // The shell, not Hono's bare text/plain: a title, a way home, and no invented face.
      expect(page).toContain("<!DOCTYPE html>");
      expect(page).toContain('href="/"');
      expect(page).not.toContain("@nobody-here");
    }
  });

  test("a public page still knows who is reading it", async () => {
    const { app } = await fixture();
    const cookie = await sessionCookie(app);

    for (const path of ["/terms", "/security"]) {
      const page = await (await app.request(path, { headers: { cookie } })).text();
      // The account menu is the shell's own evidence that the viewer was read.
      expect(page).toContain('aria-label="Create new"');
    }

    const anonymous = await (await app.request("/terms")).text();
    expect(anonymous).not.toContain('aria-label="Create new"');
  });

  test("each repository settings section speaks for itself, and deletion is red", async () => {
    const { app } = await fixture();
    const cookie = await signIn(app, "korrekt:acme:admin");

    const general = await (
      await app.request("/acme/widgets/settings/general", { headers: { cookie } })
    ).text();
    expect(general).toContain("What this repository says about itself");
    expect(general).not.toContain("Which pushes are refused");

    const branches = await (
      await app.request("/acme/widgets/settings/branches", { headers: { cookie } })
    ).text();
    expect(branches).toContain("Which pushes are refused");
    // The protection form's three approval rows have unique labels.
    expect(branches).toContain("Approvals for rule 1");
    expect(branches).toContain("From team for rule 3");

    const danger = await (
      await app.request("/acme/widgets/settings/danger", { headers: { cookie } })
    ).text();
    expect(danger).toContain("Delete this repository");
    expect(danger).toContain("btn btn--danger");
    // The confirmation pages say "Keep label" and "Keep token"; the card owes the same
    // answer, and it is the quiet one.
    expect(danger).toMatch(
      /btn btn--quiet" href="\/acme\/widgets\/settings\/general">\s*Keep repository/,
    );
    // No borrowed General lede on the Danger zone.
    expect(danger).not.toContain("what it says about itself");
  });

  test("the avatar picker is the framework's zone, not the native file control", async () => {
    const { app } = await fixture();
    const cookie = await sessionCookie(app);
    const page = await (await app.request("/settings/profile", { headers: { cookie } })).text();
    expect(page).toContain('class="upload__zone"');
    expect(page).toContain('for="avatar-file"');
    expect(page).toContain('class="upload__input visually-hidden"');
  });

  test("the email page's empty state says what to do, in the framework's empty box", async () => {
    const { app } = await fixture();
    const cookie = await sessionCookie(app);
    const page = await (await app.request("/settings/emails", { headers: { cookie } })).text();
    expect(page).toContain('class="empty"');
    expect(page).toContain("No email address is on this account.");
    expect(page).toContain("add an address below");
  });

  test("a session row names the browser and keeps the raw agent as its detail", async () => {
    const { app } = await fixture();
    const agent = "Mozilla/5.0 (X11; Linux x86_64) Gecko/20100101 Firefox/120.0";
    const cookie = await sessionCookie(app, { groups: [], userAgent: agent });

    const page = await (await app.request("/settings/sessions", { headers: { cookie } })).text();
    expect(page).toContain("Firefox on Linux");
    expect(page).toContain(`title="${agent}"`);
    // The raw string is a tooltip now, not three grey lines under every row.
    expect(page).not.toContain('class="session-agent');
  });

  test("the admin console names the GHES version and keeps each cell on one line", async () => {
    const { app, deps } = await fixture();
    const cookie = await signIn(app, "korrekt:admin");
    await deps.store.users.put(
      {
        id: "dana",
        version: 1,
        login: "dana",
        email: "dana@example.com",
        emails: [
          {
            address: "dana@example.com",
            primary: true,
            verified: false,
            visibility: "private",
            addedAt: NOW,
          },
        ],
        updatedAt: NOW,
      },
      0,
    );

    const page = await (await app.request("/admin", { headers: { cookie } })).text();
    expect(page).toContain("up · GitHub Enterprise 3.13.0");
    expect(page).toContain('class="col-address"');
    expect(page).toContain('class="pill pill--warn">not verified');
    // The verification word is no longer a second line inside the cell.
    expect(page).not.toContain('<div class="muted">not verified');
  });

  test("appearance writes a theme cookie and the page adopts it", async () => {
    const { app } = await fixture();
    const cookie = await sessionCookie(app);

    const saved = await app.request("/settings/appearance", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ theme: "dusk" }).toString(),
      redirect: "manual",
    });
    expect(saved.status).toBe(303);
    expect(saved.headers.get("set-cookie")).toContain("korrekt_theme=dusk");

    const page = await app.request("/acme/widgets", {
      headers: { cookie: `${cookie}; korrekt_theme=dusk` },
    });
    // `dusk` is the framework's name for the dark theme; one palette, one word (0065).
    expect(await page.text()).toContain('data-theme="dusk"');

    // A preference saved before the rename still selects the same theme.
    const legacy = await app.request("/acme/widgets", {
      headers: { cookie: `${cookie}; korrekt_theme=dark` },
    });
    expect(await legacy.text()).toContain('data-theme="dusk"');

    const system = await app.request("/settings/appearance", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ theme: "system" }).toString(),
      redirect: "manual",
    });
    expect(system.headers.get("set-cookie")).toContain("korrekt_theme=;");
  });

  test("the header toggle writes the theme and returns where it came from", async () => {
    const { app } = await fixture();
    const toggle = (body: Record<string, string>) =>
      app.request("/settings/theme", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams(body).toString(),
        redirect: "manual",
      });

    // Signed out on purpose: a display preference should not need an account.
    const saved = await toggle({ theme: "light", next: "/acme/widgets?state=closed" });
    expect(saved.status).toBe(303);
    expect(saved.headers.get("set-cookie")).toContain("korrekt_theme=light");
    expect(saved.headers.get("location")).toBe("/acme/widgets?state=closed");

    // A `next` that leaves the host would be an open redirect.
    const offsite = await toggle({ theme: "dark", next: "//evil.example/steal" });
    expect(offsite.headers.get("location")).toBe("/");
    const absolute = await toggle({ theme: "dark", next: "https://evil.example" });
    expect(absolute.headers.get("location")).toBe("/");

    const page = await app.request("/acme/widgets");
    expect(await page.text()).toContain('class="theme-toggle"');
  });

  test("settings requires a session and marks the current section", async () => {
    const { app } = await fixture();
    const anonymous = await app.request("/settings/profile", { redirect: "manual" });
    expect(anonymous.status).toBe(303);
    expect(anonymous.headers.get("location")).toBe("/login");

    const cookie = await sessionCookie(app);
    const page = await app.request("/settings/profile", { headers: { cookie } });
    expect(await page.text()).toContain('aria-current="page"');
    const redirect = await app.request("/settings", { headers: { cookie }, redirect: "manual" });
    expect(redirect.headers.get("location")).toBe("/settings/profile");
  });
});
