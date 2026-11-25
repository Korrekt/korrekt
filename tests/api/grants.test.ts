import { describe, expect, test } from "bun:test";

import { mintToken } from "../../src/enroute/hooks/token";

import { NOW, fixture, installCleanup, json } from "./fixtures";

installCleanup();

describe("per-user repository grants (0077)", () => {
  /** Administering a repository is the group admin role, not its write role. */
  function adminToken(): string {
    return mintToken(
      {
        sub: "user-root",
        login: "root",
        groups: ["korrekt:acme:admin"],
        exp: NOW + 3600,
        iat: NOW,
        jti: "j-root-collaborators",
      },
      "test-secret",
    );
  }

  function adminRequest(app: object, path: string, init: RequestInit = {}) {
    return (app as { request: typeof fetch }).request(path, {
      ...init,
      headers: { authorization: `Bearer ${adminToken()}`, ...(init.headers ?? {}) },
    });
  }

  /** A token for one person with no group claims at all. */
  function tokenFor(login: string): string {
    return mintToken(
      {
        sub: `user-${login}`,
        login,
        groups: [],
        exp: NOW + 3600,
        iat: NOW,
        jti: `j-${login}`,
      },
      "test-secret",
    );
  }

  async function asLogin(app: object, login: string, path: string, init: RequestInit = {}) {
    return (app as { request: typeof fetch }).request(path, {
      ...init,
      headers: { authorization: `Bearer ${tokenFor(login)}`, ...(init.headers ?? {}) },
    });
  }

  async function makePrivate(store: Awaited<ReturnType<typeof fixture>>["store"]) {
    const meta = (await store.repositories.get("acme/widgets"))!;
    await store.repositories.put(
      { ...meta, private: true, visibility: "private", version: meta.version + 1 },
      meta.version,
    );
  }

  test("an administrator grants, lists and removes one", async () => {
    const { app, request } = await fixture();

    const created = await adminRequest(app, "/api/v3/repos/acme/widgets/collaborators/alice", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ permission: "push" }),
    });
    expect(created.status).toBe(201);

    const list = await json(await request("/api/v3/repos/acme/widgets/collaborators"));
    expect(list.map((row: { login: string }) => row.login)).toEqual(["alice"]);
    expect(list[0].permissions).toMatchObject({ push: true, admin: false });

    const permission = await json(
      await request("/api/v3/repos/acme/widgets/collaborators/alice/permission"),
    );
    expect(permission.permission).toBe("write");

    // The audit record lands in the same write as the grant.
    const audit = await json(
      await request("/api/v3/orgs/acme/audit-log?action=collaborator.update"),
    );
    expect(audit.audit_log[0]).toMatchObject({
      action: "collaborator.update",
      target: "acme/widgets:alice",
    });

    const removed = await adminRequest(app, "/api/v3/repos/acme/widgets/collaborators/alice", {
      method: "DELETE",
    });
    expect(removed.status).toBe(204);
    expect(await json(await request("/api/v3/repos/acme/widgets/collaborators"))).toEqual([]);
  });

  test("a grant is the access a private repository answers to", async () => {
    const { app, store, request } = await fixture();
    await makePrivate(store);

    // No grant, no group: a private repository is a 404 to this person.
    const before = await asLogin(app, "alice", "/api/v3/repos/acme/widgets");
    expect(before.status).toBe(404);

    await adminRequest(app, "/api/v3/repos/acme/widgets/collaborators/alice", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ permission: "pull" }),
    });

    const readable = await asLogin(app, "alice", "/api/v3/repos/acme/widgets");
    expect(readable.status).toBe(200);
    const asRead = await json(readable);
    expect(asRead.permissions).toMatchObject({ push: false, admin: false });

    // Read is not write: opening an issue is refused, and the refusal is a 403.
    const refused = await asLogin(app, "alice", "/api/v3/repos/acme/widgets/issues", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "Nope" }),
    });
    expect(refused.status).toBe(403);

    await adminRequest(app, "/api/v3/repos/acme/widgets/collaborators/alice", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ permission: "push" }),
    });
    const writable = await asLogin(app, "alice", "/api/v3/repos/acme/widgets/issues", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "Yes" }),
    });
    expect(writable.status).toBe(201);
  });

  test("only an administrator of the repository may grant", async () => {
    const { app, store } = await fixture();
    await makePrivate(store);
    await adminRequest(app, "/api/v3/repos/acme/widgets/collaborators/alice", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ permission: "push" }),
    });

    const denied = await asLogin(app, "alice", "/api/v3/repos/acme/widgets/collaborators/bob", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ permission: "push" }),
    });
    expect(denied.status).toBe(403);
  });

  test("an unknown role is refused by the name it should have used", async () => {
    const { app } = await fixture();
    const refused = await adminRequest(app, "/api/v3/repos/acme/widgets/collaborators/alice", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ permission: "owner" }),
    });
    expect(refused.status).toBe(422);
    expect((await json(refused)).message).toContain("pull, triage, push, maintain or admin");
  });
});
