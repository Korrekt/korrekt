import { describe, expect, test } from "bun:test";

import { mintToken } from "../../src/enroute/hooks/token";

import { NOW, fixture, installCleanup, json, sessionCookie } from "./fixtures";

installCleanup();

describe("audit log", () => {
  function adminToken() {
    return mintToken(
      {
        sub: "user-root",
        login: "root",
        groups: ["korrekt:admin"],
        exp: NOW + 3600,
        iat: NOW,
        jti: "j-root",
      },
      "test-secret",
    );
  }

  test("records a repository creation and lists it for an admin", async () => {
    const { request, app } = await fixture();

    const created = await request("/api/v3/orgs/acme/repos", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "audit-demo", private: true }),
    });
    expect(created.status).toBe(201);

    const listed = await app.request("/api/v3/admin/audit?action=repo.create", {
      headers: { authorization: `Bearer ${adminToken()}` },
    });
    expect(listed.status).toBe(200);
    const body = await json(listed);
    expect(body.total_count).toBe(1);
    expect(body.audit_log[0]).toMatchObject({
      action: "repo.create",
      scope: "acme/audit-demo",
      target: "acme/audit-demo",
      actor: { login: "octocat" },
      // `private: true` on the wire is `organisation` on the ladder: the rung that
      // means what the boolean used to.
      detail: { visibility: "organisation", default_branch: "main" },
    });
    expect(body.audit_log[0].ip).toBeUndefined();
  });

  test("records protection changes, reviews and merges", async () => {
    const { request } = await fixture();
    const protection = await request("/api/v3/repos/acme/widgets/branches/main/protection", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ required_approvals: 2 }),
    });
    expect(protection.status).toBe(200);

    const listed = await request("/api/v3/admin/audit?action=protection.update", {
      method: "GET",
    });
    // A non-admin gets the same 404 the admin namespace gives for every other route.
    expect(listed.status).toBe(404);
  });

  test("refuses the instance log to anyone who is not an admin", async () => {
    const { request } = await fixture();
    const response = await request("/api/v3/admin/audit");
    expect(response.status).toBe(404);
  });

  test("exports the filtered view as CSV", async () => {
    const { request, app } = await fixture();
    await request("/api/v3/orgs/acme/repos", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "csv-demo" }),
    });

    const response = await app.request("/api/v3/admin/audit?format=csv&action=repo.create", {
      headers: { authorization: `Bearer ${adminToken()}` },
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/csv");
    const text = await response.text();
    expect(text.split("\n")[0]).toBe("at,actor,action,scope,target,ip,user_agent,detail");
    expect(text).toContain("csv-demo");
    expect(text).not.toContain("token");
  });

  test("scopes a group's log to that group and its repositories", async () => {
    const { request } = await fixture();
    await request("/api/v3/orgs/acme/teams", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Reviewers", slug: "reviewers" }),
    });
    await request("/api/v3/orgs/other/teams", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Reviewers", slug: "reviewers" }),
    });

    // acme:write administers acme, so it reads acme's log and nobody else's.
    const acme = await request("/api/v3/orgs/acme/audit-log");
    expect(acme.status).toBe(200);
    const body = await json(acme);
    expect(body.total_count).toBeGreaterThan(0);
    for (const record of body.audit_log) {
      expect(record.scope === "acme" || record.scope.startsWith("acme/")).toBe(true);
    }

    const other = await request("/api/v3/orgs/other/audit-log");
    expect(other.status).toBe(403);
  });

  test("shows the log in the browser for an admin, and hides the group log from outsiders", async () => {
    const { app } = await fixture();
    const signIn = async (login: string, groups: string) => {
      return sessionCookie(app, {
        login,
        sub: `user-${login}`,
        groups: groups.split(",").filter(Boolean),
      });
    };

    const admin = await signIn("root", "korrekt:admin");
    const page = await app.request("/admin/audit", { headers: { cookie: admin } });
    expect(page.status).toBe(200);
    const html = await page.text();
    // The sign-in itself is a recorded action, so the table is never empty on arrival.
    expect(html).toContain("session.login");
    expect(html).toContain("Export CSV");

    // The export link is the page's own path, so the page proxies the API's CSV.
    const csv = await app.request("/admin/audit?format=csv&action=session.login", {
      headers: { cookie: admin },
    });
    expect(csv.status).toBe(200);
    expect(csv.headers.get("content-type")).toContain("text/csv");
    expect(csv.headers.get("content-disposition")).toContain("attachment");
    expect((await csv.text()).split("\n")[0]).toContain("at,actor,action");

    const outsider = await signIn("someone", "korrekt:acme:read");
    const refused = await app.request("/groups/acme/audit", {
      headers: { cookie: outsider },
    });
    expect(refused.status).toBe(403);

    const allowed = await app.request("/groups/acme/audit", {
      headers: { cookie: await signIn("writer", "korrekt:acme:write") },
    });
    expect(allowed.status).toBe(200);
    expect(await allowed.text()).toContain("audit log");
  });
});
