import { describe, expect, test } from "bun:test";

import { fixture, installCleanup, json, sessionCookie } from "./fixtures";

installCleanup();

describe("groups and teams", () => {
  async function signIn(
    app: Awaited<ReturnType<typeof fixture>>["app"],
    login: string,
    groups: string,
  ) {
    return sessionCookie(app, {
      login,
      sub: `user-${login}`,
      groups: groups.split(",").filter(Boolean),
    });
  }

  test("creates a group, two teams and a member, and shows them on the profile", async () => {
    const { app } = await fixture();
    const cookie = await signIn(app, "octocat", "korrekt:acme:write");

    const created = await app.request("/groups", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        key: "acme",
        name: "Acme",
        description: "Anvils and rockets",
      }).toString(),
      redirect: "manual",
    });
    expect(created.status).toBe(303);

    const teams: Array<[string, string]> = [
      ["Core", "core"],
      ["Security", "security"],
    ];
    for (const [name, slug] of teams) {
      const team = await app.request("/groups/acme/teams", {
        method: "POST",
        headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ name, slug, description: "" }).toString(),
        redirect: "manual",
      });
      expect(team.status).toBe(303);
    }

    const added = await app.request("/groups/acme/teams/security/members", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ login: "hubot", action: "add" }).toString(),
      redirect: "manual",
    });
    expect(added.status).toBe(303);

    const page = await app.request("/groups/acme", { headers: { cookie } });
    const markup = await page.text();
    expect(markup).toContain("Acme");
    expect(markup).toContain("Anvils and rockets");
    expect(markup).toContain("Security");

    const team = await app.request("/groups/acme/teams/security", { headers: { cookie } });
    const teamMarkup = await team.text();
    expect(teamMarkup).toContain("hubot");
    expect(teamMarkup).toContain("Add member");

    const confirm = await app.request("/groups/acme/teams/security/members/hubot/remove", {
      headers: { cookie },
    });
    expect(confirm.status).toBe(200);
    const confirmMarkup = await confirm.text();
    expect(confirmMarkup).toContain("Remove hubot");
    expect(confirmMarkup).toContain("btn btn--danger");
    expect(confirmMarkup).toContain('name="confirm" value="1"');

    const refused = await app.request("/groups/acme/teams/security/members", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ login: "hubot", action: "remove" }).toString(),
      redirect: "manual",
    });
    expect(refused.status).toBe(422);

    const removed = await app.request("/groups/acme/teams/security/members", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        login: "hubot",
        action: "remove",
        confirm: "1",
      }).toString(),
      redirect: "manual",
    });
    expect(removed.status).toBe(303);
    expect(
      await (await app.request("/groups/acme/teams/security", { headers: { cookie } })).text(),
    ).not.toContain("hubot");

    const apiTeams = await json(
      await app.request("/api/v3/orgs/acme/teams", { headers: { cookie } }),
    );
    expect(apiTeams.map((item: { slug: string }) => item.slug)).toEqual(["core", "security"]);
  });

  test("a team the caller does not administer cannot be edited", async () => {
    const { app } = await fixture();
    const owner = await signIn(app, "octocat", "korrekt:acme:write");
    await app.request("/groups/acme/teams", {
      method: "POST",
      headers: { cookie: owner, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ name: "Core", slug: "core" }).toString(),
      redirect: "manual",
    });

    const outsider = await signIn(app, "hubot", "korrekt:globex:read");
    const attempt = await app.request("/api/v3/orgs/acme/teams", {
      method: "POST",
      headers: {
        cookie: outsider,
        "content-type": "application/json",
        origin: "http://github.localhost",
      },
      body: JSON.stringify({ name: "Rogue", slug: "rogue" }),
    });
    expect(attempt.status).toBe(403);
  });

  test("a group key cannot be a path: there are no sub-groups", async () => {
    const { app } = await fixture();
    const cookie = await signIn(app, "octocat", "korrekt:acme:write");
    const response = await app.request("/groups", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ key: "acme/sub", name: "Nested" }).toString(),
      redirect: "manual",
    });
    expect(response.status).toBe(422);
  });

  test("a public group is visible to a signed-out visitor", async () => {
    const { app } = await fixture();
    const cookie = await signIn(app, "octocat", "korrekt:acme:write");
    await app.request("/groups", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ key: "acme", name: "Acme" }).toString(),
      redirect: "manual",
    });

    const anonymous = await app.request("/groups");
    expect(anonymous.status).toBe(200);
    expect(await anonymous.text()).toContain("acme");
  });

  test("an empty group says what to do next, and its deletion is red", async () => {
    const { app } = await fixture();
    const cookie = await signIn(app, "octocat", "korrekt:admin");
    await app.request("/groups", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ key: "empty", name: "Empty" }).toString(),
      redirect: "manual",
    });

    const page = await (await app.request("/groups/empty", { headers: { cookie } })).text();
    expect(page).toContain('class="empty"');
    expect(page).toContain("This group has no teams yet.");
    expect(page).toContain('href="/groups/empty/teams"');

    const settings = await (
      await app.request("/groups/empty/settings", { headers: { cookie } })
    ).text();
    expect(settings).toContain("Delete this group");
    expect(settings).toContain("btn btn--danger");
  });
});
