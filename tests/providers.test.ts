import { afterEach, describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { ApiDeps, ApiEnv } from "../src/api/v3/helpers";
import { createIdentityPublicRouter, registerIdentityRoutes } from "../src/api/v3/identity";
import { createSessionService } from "../src/auth/session";
import type { OidcIdentity } from "../src/auth/oidc";
import type { EnrouteClient } from "../src/enroute/api/client";
import type { RepositoryRegistry } from "../src/enroute/api/registry";
import { attachIdentity } from "../src/identity/registry";
import { createIdentityService, IdentityError } from "../src/identity/service";
import { createMemoryIdentityStore } from "../src/identity/store";
import { createJsonlStore } from "../src/store/store";
import type { Store } from "../src/store/types";

const NOW = 1_700_000_000;
const ORIGIN = "https://forge.example";

const dirs: string[] = [];
const stores: Store[] = [];

afterEach(async () => {
  for (const store of stores.splice(0)) {
    try {
      await store.close();
    } catch {
      // Already closed.
    }
  }
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function setup() {
  const dataDir = mkdtempSync(join(tmpdir(), "korrekt-providers-"));
  dirs.push(dataDir);
  const store = createJsonlStore({ dataDir, lock: false });
  stores.push(store);
  const clock = { now: NOW };
  const service = createIdentityService({
    store,
    identity: createMemoryIdentityStore(),
    now: () => clock.now,
    publicUrl: ORIGIN,
  });
  return { store, service, clock };
}

async function person(store: Store, login: string, email: string): Promise<void> {
  await store.users.put(
    {
      id: login,
      version: 1,
      login,
      email,
      emails: [
        { address: email, primary: true, verified: true, visibility: "private", addedAt: NOW },
      ],
      updatedAt: NOW,
    },
    0,
  );
}

function identity(overrides: Partial<OidcIdentity> = {}): OidcIdentity {
  return {
    sub: "subject-1",
    login: "ignored-by-korrekt",
    email: "alice@example.com",
    emailVerified: true,
    groups: [],
    ...overrides,
  };
}

async function refusal(promise: Promise<unknown>): Promise<IdentityError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof IdentityError) return error;
    throw error;
  }
  throw new Error("expected the request to be refused");
}

const provider = (overrides: Record<string, unknown> = {}) => ({
  id: "okta",
  name: "Okta",
  issuer: "https://idp.example",
  clientId: "korrekt-client",
  clientSecret: "s3cret",
  autoLink: true,
  autoProvision: false,
  ...overrides,
});

describe("providers: the rows", () => {
  test("several providers coexist and the secret never leaves in a view", async () => {
    const { service } = setup();
    await service.saveProvider(provider());
    await service.saveProvider(
      provider({ id: "entra", name: "Entra", issuer: "https://login.example" }),
    );

    const listed = await service.listProviders();
    expect(listed.map((entry) => entry.id)).toEqual(["entra", "okta"]);
    for (const view of listed) {
      expect(view.hasSecret).toBe(true);
      expect((view as unknown as Record<string, unknown>).clientSecret).toBeUndefined();
    }
    expect((await service.provider("okta"))?.clientSecret).toBe("s3cret");
  });

  test("an update keeps the existing secret when none is supplied", async () => {
    const { service } = setup();
    await service.saveProvider(provider());
    await service.saveProvider({ ...provider(), clientSecret: undefined, name: "Okta renamed" });
    const record = await service.provider("okta");
    expect(record?.name).toBe("Okta renamed");
    expect(record?.clientSecret).toBe("s3cret");
  });

  test("invalid provider input is refused rather than stored", async () => {
    const { service } = setup();
    const noName = await refusal(service.saveProvider(provider({ name: " " })));
    expect(noName.code).toBe("invalid_provider");
    const noIssuer = await refusal(service.saveProvider(provider({ issuer: "not a url" })));
    expect(noIssuer.code).toBe("invalid_provider");
    const noClient = await refusal(service.saveProvider(provider({ clientId: "" })));
    expect(noClient.code).toBe("invalid_provider");
  });

  test("the single-provider environment record is created once, only when no rows exist", async () => {
    const { service } = setup();
    const legacy = await service.ensureLegacyProvider({
      issuer: "https://idp.example",
      clientId: "env-client",
      clientSecret: "env-secret",
      groupsClaim: "roles",
    });
    expect(legacy?.id).toBe("default");
    expect(legacy?.groupsClaim).toBe("roles");

    const again = await service.ensureLegacyProvider({
      issuer: "https://other.example",
      clientId: "other",
    });
    expect(again?.issuer).toBe("https://idp.example");

    await service.saveProvider(provider());
    // The environment's record is idempotent; a second, different config does not
    // replace it behind the administrator's back.
    const still = await service.ensureLegacyProvider({
      issuer: "https://third.example",
      clientId: "x",
    });
    expect(still?.issuer).toBe("https://idp.example");
    expect((await service.listProviders()).map((entry) => entry.id)).toEqual(["default", "okta"]);
  });

  test("the per-provider sign-in URL carries that provider's callback and PKCE", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "korrekt-providers-oidc-"));
    dirs.push(dataDir);
    const store = createJsonlStore({ dataDir, lock: false });
    stores.push(store);
    const discovery = {
      issuer: "https://idp.example",
      authorization_endpoint: "https://idp.example/authorize",
      token_endpoint: "https://idp.example/token",
      jwks_uri: "https://idp.example/jwks",
    };
    const fakeFetch = (async (input: string | URL | Request) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url === "https://idp.example/.well-known/openid-configuration") {
        return new Response(JSON.stringify(discovery), {
          headers: { "content-type": "application/json" },
        });
      }
      throw new Error(`unexpected fetch ${url}`);
    }) as unknown as typeof fetch;
    const service = createIdentityService({
      store,
      identity: createMemoryIdentityStore(),
      now: () => NOW,
      publicUrl: ORIGIN,
      oidc: { fetch: fakeFetch },
    });
    await service.saveProvider(provider());
    attachIdentity(store, service);

    const deps = {
      enroute: {} as EnrouteClient,
      store,
      registry: {} as RepositoryRegistry,
      publicUrl: ORIGIN,
      apiBaseUrl: `${ORIGIN}/api/v3`,
      ghesVersion: "3.13.0",
      tokenSecret: "token-secret",
      now: () => NOW,
      session: createSessionService({ secret: "session-secret", publicUrl: ORIGIN }),
    } as ApiDeps;
    const app = new Hono();
    app.route("/auth", createIdentityPublicRouter(deps));

    const response = await app.request("/auth/oidc/okta", { redirect: "manual" });
    expect(response.status).toBe(303);
    const location = new URL(response.headers.get("location") as string);
    expect(location.origin).toBe("https://idp.example");
    expect(location.searchParams.get("client_id")).toBe("korrekt-client");
    expect(location.searchParams.get("redirect_uri")).toBe(`${ORIGIN}/auth/oidc/okta/callback`);
    expect(location.searchParams.get("code_challenge_method")).toBe("S256");
    expect(location.searchParams.get("state")).toBeTruthy();
    expect(response.headers.get("set-cookie")).toContain("korrekt_identity_oidc=");
  });

  test("each provider gets its own callback address", async () => {
    const { service } = setup();
    await service.saveProvider(provider());
    const record = await service.provider("okta");
    const oidc = service.oidcFor(record as NonNullable<typeof record>);
    expect(oidc.redirectUri).toBe(`${ORIGIN}/auth/oidc/okta/callback`);
  });
});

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
      c.set("claims", {
        sub: "admin-1",
        login: "root",
        groups,
        iat: NOW,
        exp: NOW + 3600,
      });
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

describe("providers: identity resolution", () => {
  test("a verified email auto-links to the existing account", async () => {
    const { service, store, clock } = setup();
    await person(store, "alice", "alice@example.com");
    await service.saveProvider(provider());

    const resolved = await service.resolveOidcLogin("okta", identity());
    expect(resolved).toMatchObject({ login: "alice", linked: true, created: false });
    expect(await store.users.list()).toHaveLength(1);

    clock.now += 60;
    const again = await service.resolveOidcLogin(
      "okta",
      identity({ email: undefined, emailVerified: undefined, groups: ["eng"] }),
    );
    expect(again.login).toBe("alice");
    expect(again.linked).toBe(false);
  });

  test("matching ignores the case of the address", async () => {
    const { service, store } = setup();
    await person(store, "alice", "Alice@Example.com");
    await service.saveProvider(provider());
    const resolved = await service.resolveOidcLogin(
      "okta",
      identity({ email: "ALICE@example.COM" }),
    );
    expect(resolved.login).toBe("alice");
  });

  test("auto-link happens only on a verified email", async () => {
    const { service, store } = setup();
    await person(store, "alice", "alice@example.com");
    await service.saveProvider(provider());

    const unverified = await refusal(
      service.resolveOidcLogin("okta", identity({ emailVerified: false })),
    );
    expect(unverified.code).toBe("email_unverified");
    expect(unverified.status).toBe(403);

    const silent = await refusal(
      service.resolveOidcLogin("okta", identity({ emailVerified: undefined })),
    );
    expect(silent.code).toBe("email_unverified");

    // No link was written, so the next verified attempt is still the first link.
    const resolved = await service.resolveOidcLogin("okta", identity());
    expect(resolved.linked).toBe(true);
  });

  test("a provider that asserts no email cannot auto-link", async () => {
    const { service, store } = setup();
    await person(store, "alice", "alice@example.com");
    await service.saveProvider(provider());
    const error = await refusal(service.resolveOidcLogin("okta", identity({ email: undefined })));
    expect(error.code).toBe("email_required");
  });

  test("auto-link can be switched off while a provider is still trusted", async () => {
    const { service, store } = setup();
    await person(store, "alice", "alice@example.com");
    await service.saveProvider(provider({ autoLink: false }));
    const error = await refusal(service.resolveOidcLogin("okta", identity()));
    expect(error.code).toBe("link_disabled");
  });

  test("auto-provision creates an account with the verified address", async () => {
    const { service, store } = setup();
    await service.saveProvider(provider({ autoProvision: true }));

    const resolved = await service.resolveOidcLogin(
      "okta",
      identity({ sub: "bob-1", email: "bob@example.com" }),
    );
    expect(resolved).toMatchObject({ login: "bob", created: true, linked: true });

    const created = await store.users.get("bob");
    expect(created?.email).toBe("bob@example.com");
    expect(created?.emails?.[0]).toMatchObject({ verified: true, primary: true });

    const second = await service.resolveOidcLogin(
      "okta",
      identity({ sub: "bob-2", email: "bob@example.com" }),
    );
    expect(second).toMatchObject({ login: "bob", created: false, linked: true });
    expect(await store.users.list()).toHaveLength(1);
  });

  test("a derived login that is taken gets a suffix", async () => {
    const { service, store } = setup();
    await person(store, "bob", "bob@example.org");
    await service.saveProvider(provider({ autoProvision: true }));
    const resolved = await service.resolveOidcLogin(
      "okta",
      identity({ sub: "bob-1", email: "bob@example.com" }),
    );
    expect(resolved.login).toBe("bob-2");
  });

  test("no account and no auto-provision is a refusal, not an empty session", async () => {
    const { service, store } = setup();
    await service.saveProvider(provider());
    const error = await refusal(
      service.resolveOidcLogin("okta", identity({ email: "stranger@example.com" })),
    );
    expect(error.code).toBe("provision_disabled");
    expect(await store.users.list()).toHaveLength(0);
  });

  test("group mapping translates and can drop what it does not name", async () => {
    const { service, store } = setup();
    await person(store, "alice", "alice@example.com");
    await service.saveProvider(
      provider({
        groupMapping: { eng: "widgets" },
        unmappedGroups: "drop",
      }),
    );
    const mapped = await service.resolveOidcLogin("okta", identity({ groups: ["eng", "sales"] }));
    expect(mapped.groups).toEqual(["widgets"]);

    await service.saveProvider(
      provider({ groupMapping: {}, unmappedGroups: "keep", clientSecret: undefined }),
    );
    const kept = await service.resolveOidcLogin("okta", identity({ groups: ["eng", "sales"] }));
    expect(kept.groups.sort()).toEqual(["eng", "sales"]);
  });

  test("a disabled provider and an unknown provider both refuse", async () => {
    const { service } = setup();
    await service.saveProvider(provider({ enabled: false }));
    const disabled = await refusal(service.resolveOidcLogin("okta", identity()));
    expect(disabled.code).toBe("provider_disabled");
    const missing = await refusal(service.resolveOidcLogin("nope", identity()));
    expect(missing.code).toBe("unknown_provider");
  });

  test("provider deletion removes its links", async () => {
    const { service, store } = setup();
    await person(store, "alice", "alice@example.com");
    await service.saveProvider(provider());
    await service.resolveOidcLogin("okta", identity());
    expect(await service.removeProvider("okta")).toBe(true);
    expect(await service.provider("okta")).toBeUndefined();

    await service.saveProvider(provider());
    // The old link is gone, so this is a fresh link rather than an inherited one.
    const resolved = await service.resolveOidcLogin("okta", identity());
    expect(resolved.linked).toBe(true);
    expect(await store.users.list()).toHaveLength(1);
  });
});
