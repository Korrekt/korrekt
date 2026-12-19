import { describe, expect, test } from "bun:test";

import { Hono } from "hono";
import type { ApiDeps, ApiEnv } from "../../src/api/v3/helpers";
import { registerIdentityRoutes } from "../../src/api/v3/identity";
import { createSessionService } from "../../src/auth/session";
import type { EnrouteClient } from "../../src/enroute/api/client";
import type { RepositoryRegistry } from "../../src/enroute/api/registry";
import { attachIdentity } from "../../src/identity/registry";
import { createIdentityService } from "../../src/identity/service";
import { accessFromClaims } from "../../src/policy/access";
import type { Store } from "../../src/store/types";
import { NOW, ORIGIN, provider, setup } from "./fixtures";

describe("providers: admin routes", () => {
  function mount(
    store: Store,
    service: ReturnType<typeof createIdentityService>,
    groups: string[],
  ) {
    attachIdentity(store, service);
    const deps: ApiDeps = {
      enroute: {} as EnrouteClient,
      store,
      registry: {} as RepositoryRegistry,
      publicUrl: ORIGIN,
      apiBaseUrl: `${ORIGIN}/api/v3`,
      ghesVersion: "3.13.0",
      tokenSecret: "token-secret",
      now: () => NOW,
      session: createSessionService({ secret: "session-secret", publicUrl: ORIGIN }),
    };
    const api = new Hono<ApiEnv>();
    api.use("*", async (c, next) => {
      const claims = {
        sub: "admin-1",
        login: "root",
        groups,
        iat: NOW,
        exp: NOW + 3600,
      };
      c.set("claims", claims);
      // The real router resolves access from the store for every request before a route
      // runs; a harness that skipped it would reach the routes with nothing resolved.
      c.set("access", await accessFromClaims(store, claims));
      await next();
    });
    registerIdentityRoutes(api, deps);
    return api;
  }

  test("only an administrator may change identity settings or providers", async () => {
    const { store, service } = setup();
    const api = mount(store, service, []);
    const refused = await api.request("/admin/identity", { method: "GET" });
    expect(refused.status).toBe(403);
    const settings = await api.request("/admin/identity/settings", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sessions: { idleSeconds: 3_600 } }),
    });
    expect(settings.status).toBe(403);
    expect(await service.listProviders()).toHaveLength(0);
  });

  test("an administrator can read and update settings, and add a provider", async () => {
    const { store, service } = setup();
    const api = mount(store, service, ["korrekt:admin"]);

    const read = await api.request("/admin/identity");
    expect(read.status).toBe(200);
    const initial = (await read.json()) as {
      settings: { sessions: { idleSeconds: number; absoluteSeconds: number } };
      providers: unknown[];
    };
    expect(initial.settings.sessions).toEqual({
      idleSeconds: 7 * 86_400,
      absoluteSeconds: 30 * 86_400,
    });
    expect(initial.providers).toEqual([]);
    // 0079: a switch that changed nothing is gone from the policy, not left as decoration.
    expect(initial.settings).not.toHaveProperty("accounts");

    const updated = await api.request("/admin/identity/settings", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        sessions: { idleSeconds: 3_600, absoluteSeconds: 7_200 },
        passkeys: { userVerification: "preferred" },
      }),
    });
    expect(updated.status).toBe(200);
    expect((await updated.json()) as object).toMatchObject({
      settings: {
        sessions: { idleSeconds: 3_600, absoluteSeconds: 7_200 },
        passkeys: { userVerification: "preferred" },
      },
    });

    const created = await api.request("/admin/identity/providers", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(provider({ id: "okta" })),
    });
    expect(created.status).toBe(201);
    const view = (await created.json()) as Record<string, unknown>;
    expect(view.id).toBe("okta");
    expect(view.hasSecret).toBe(true);
    expect(view.clientSecret).toBeUndefined();

    const listed = await api.request("/admin/identity/providers");
    expect(((await listed.json()) as { providers: unknown[] }).providers).toHaveLength(1);

    const removed = await api.request("/admin/identity/providers/okta", { method: "DELETE" });
    expect(removed.status).toBe(204);
    expect(await service.listProviders()).toHaveLength(0);
  });

  test("an administrator creates an account and receives its first sign-in code", async () => {
    const { store, service } = setup();
    const api = mount(store, service, ["korrekt:admin"]);

    const created = await api.request("/admin/identity/accounts", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ login: "alice", displayName: "Alice" }),
    });
    expect(created.status).toBe(201);
    const minted = (await created.json()) as { login: string; code: string; expiresAt: number };
    expect(minted.login).toBe("alice");
    expect(minted.code).toMatch(/^[A-Z2-9]{4}(-[A-Z2-9]{4}){3}$/);
    expect((await store.users.get("alice"))?.displayName).toBe("Alice");

    // The code the administrator was handed is the way in.
    expect(await service.redeemSignInCode({ login: "alice", code: minted.code })).toEqual({
      login: "alice",
      method: "admin",
    });

    const again = await api.request("/admin/identity/accounts", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ login: "alice" }),
    });
    expect(again.status).toBe(409);

    const invalid = await api.request("/admin/identity/accounts", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ login: "not a login" }),
    });
    expect(invalid.status).toBe(422);

    const audit = (await store.audit.list()).filter((record) => record.action === "account.create");
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ target: "alice", actor: { login: "root" } });
  });

  test("a bad settings patch is a 422, not a silently clamped value", async () => {
    const { store, service } = setup();
    const api = mount(store, service, ["korrekt:admin"]);
    const response = await api.request("/admin/identity/settings", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sessions: { idleSeconds: 10 } }),
    });
    expect(response.status).toBe(422);
    expect(((await response.json()) as { message: string }).message).toContain("not valid");
  });
});
