import { describe, expect, test } from "bun:test";

import { mintToken } from "../../src/enroute/hooks/token";

import { NOW, fixture, installCleanup, json } from "./fixtures";

installCleanup();

describe("group membership (D36)", () => {
  function tokenFor(login: string, groups: string[] = []) {
    return mintToken(
      {
        sub: `user-${login}`,
        login,
        groups,
        exp: NOW + 3600,
        iat: NOW,
        jti: `j-${login}`,
      },
      "test-secret",
    );
  }

  async function createGroup(
    request: Awaited<ReturnType<typeof fixture>>["request"],
    key = "acme",
  ): Promise<void> {
    const created = await request(`/api/v3/orgs/${key}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: key, description: "" }),
    });
    expect(created.status).toBe(200);
  }

  test("a Korrekt-managed group grants access from its roster, with no claims at all", async () => {
    const { request, deps, app, store } = await fixture();
    deps.membershipDefault = "korrekt";
    await createGroup(request);

    // A private repository, so a read is a real decision.
    await request("/api/v3/orgs/acme/repos", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "secret", private: true }),
    });

    const anon = await app.request("/api/v3/repos/acme/secret", {
      headers: { authorization: `Bearer ${tokenFor("alice")}` },
    });
    expect(anon.status).toBe(404);

    const added = await request("/api/v3/orgs/acme/memberships/alice", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ role: "member" }),
    });
    expect(added.status).toBe(204);

    const allowed = await app.request("/api/v3/repos/acme/secret", {
      headers: { authorization: `Bearer ${tokenFor("alice")}` },
    });
    expect(allowed.status).toBe(200);

    // A member reads and does not administer.
    const refused = await app.request("/api/v3/orgs/acme/teams", {
      method: "POST",
      headers: {
        authorization: `Bearer ${tokenFor("alice")}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ name: "Sneaky", slug: "sneaky" }),
    });
    expect(refused.status).toBe(403);

    const roster = await store.groups.get("acme");
    expect(roster?.membershipSource).toBe("korrekt");
    expect(roster?.members).toEqual(["alice", "octocat"]);
    expect(roster?.admins).toEqual(["octocat"]);
  });

  test("switching a group to the identity provider hands access back to claims", async () => {
    const { request, deps, app } = await fixture();
    deps.membershipDefault = "korrekt";
    await createGroup(request);
    await request("/api/v3/orgs/acme/memberships/alice", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ role: "member" }),
    });
    await request("/api/v3/orgs/acme/repos", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "secret", private: true }),
    });

    const before = await app.request("/api/v3/repos/acme/secret", {
      headers: { authorization: `Bearer ${tokenFor("alice")}` },
    });
    expect(before.status).toBe(200);

    const switched = await request("/api/v3/orgs/acme", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ membership_source: "idp" }),
    });
    expect(switched.status).toBe(200);

    const after = await app.request("/api/v3/repos/acme/secret", {
      headers: { authorization: `Bearer ${tokenFor("alice")}` },
    });
    expect(after.status).toBe(404);

    // …and a claim that names the group works again immediately.
    const claimed = await app.request("/api/v3/repos/acme/secret", {
      headers: { authorization: `Bearer ${tokenFor("bob", ["korrekt:acme:read"])}` },
    });
    expect(claimed.status).toBe(200);
  });

  test("an IdP-managed group refuses roster edits with an explanation", async () => {
    const { request, store } = await fixture();
    await createGroup(request);
    const group = (await store.groups.get("acme"))!;
    await store.groups.put({ ...group, membershipSource: "idp", version: 2 }, 1);

    const refused = await request("/api/v3/orgs/acme/memberships/alice", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ role: "member" }),
    });
    expect(refused.status).toBe(409);
    expect((await json(refused)).message).toContain("identity provider");
  });

  test("a Korrekt-managed group always keeps one admin", async () => {
    const { request, deps } = await fixture();
    deps.membershipDefault = "korrekt";
    await createGroup(request);

    const refusal = await request("/api/v3/orgs/acme/memberships/octocat", {
      method: "DELETE",
    });
    expect(refusal.status).toBe(422);
    expect((await json(refusal)).message).toContain("at least one admin");
  });

  test("membership changes are audited", async () => {
    const { request, deps, app } = await fixture();
    deps.membershipDefault = "korrekt";
    await createGroup(request);
    await request("/api/v3/orgs/acme/memberships/alice", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ role: "admin" }),
    });

    const root = mintToken(
      { sub: "user-root", login: "root", groups: ["korrekt:admin"], exp: NOW + 3600, iat: NOW },
      "test-secret",
    );
    const listed = await app.request("/api/v3/admin/audit?action=group.membership", {
      headers: { authorization: `Bearer ${root}` },
    });
    const body = await json(listed);
    expect(body.audit_log[0]).toMatchObject({
      action: "group.membership",
      scope: "acme",
      target: "acme:alice",
      detail: { added: true, admin: true },
    });
  });
});
