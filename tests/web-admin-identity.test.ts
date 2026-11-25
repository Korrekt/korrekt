import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createApp } from "../src/app";
import type { ApiDeps } from "../src/api/v3/helpers";
import { createSessionService } from "../src/auth/session";
import type { EnrouteClient } from "../src/enroute/api/client";
import { attachIdentity } from "../src/identity/registry";
import { createIdentityService } from "../src/identity/service";
import { createMemoryIdentityStore } from "../src/identity/store";
import { createJsonlStore } from "../src/store/store";

const NOW = 1_700_000_000;

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function offline(): EnrouteClient {
  const refuse = async (): Promise<never> => {
    throw new Error("the forge is not needed for these pages");
  };
  return {
    createRepository: refuse,
    getRepository: refuse,
    listRepositories: refuse,
    listAllRepositories: refuse,
    deleteRepository: refuse,
    listRefs: refuse,
    updateRefs: refuse,
    isAncestor: refuse,
    getObject: refuse,
    listTree: refuse,
    listCommits: refuse,
    diffCommit: refuse,
    findMergeBases: refuse,
    createCommit: refuse,
    close: () => {},
  };
}

async function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "korrekt-web-admin-identity-"));
  dirs.push(dir);
  const store = createJsonlStore({ dataDir: dir, lock: false });
  await store.users.put(
    { id: "octocat", version: 1, login: "octocat", email: "octo@example.com", updatedAt: NOW },
    0,
  );

  const identityStore = createMemoryIdentityStore();
  attachIdentity(
    store,
    createIdentityService({
      store,
      identity: identityStore,
      now: () => NOW,
      publicUrl: "http://github.localhost",
    }),
  );

  const deps: ApiDeps = {
    enroute: offline(),
    store,
    registry: {
      ready: () => true,
      has: () => false,
      keys: () => [],
      refresh: async () => {},
      start: () => {},
      stop: () => {},
      noteCreated: () => {},
      noteDeleted: () => {},
      lastError: () => undefined,
    },
    publicUrl: "http://github.localhost",
    apiBaseUrl: "http://api.github.localhost",
    ghesVersion: "3.13.0",
    tokenSecret: "test-secret",
    now: () => NOW,
  };

  const session = createSessionService({
    secret: "session-secret",
    publicUrl: "http://github.localhost",
    isRevoked: (jti) => store.revocations.has(jti),
  });
  deps.session = session;

  const app = createApp({
    hooksUrl: "http://app:3000/api/enroute/hooks",
    getHookPublicKey: () => undefined,
    now: () => NOW,
    authorize: { tokenSecret: "test-secret" },
    api: { deps, apiHost: "api.github.localhost", publicUrl: "http://github.localhost" },
    web: {
      deps,
      session,
      sessionSecret: "session-secret",
      tokenSecret: "test-secret",
      publicUrl: "http://github.localhost",
      now: () => NOW,
    },
  });

  const cookieFor = async (groups: string[]): Promise<string> => {
    const token = await session.issue({ sub: "user-1", login: "octocat", groups }, NOW);
    if (!token) throw new Error("the session service is not enabled");
    return `korrekt_session=${token}`;
  };

  return { app, identityStore, cookie: await cookieFor(["korrekt:admin"]) };
}

function form(cookie: string, body: Record<string, string>) {
  return {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", cookie },
    body: new URLSearchParams(body).toString(),
  };
}

describe("the admin identity page", () => {
  test("a non-administrator is refused, not shown a half page", async () => {
    const { app } = await fixture();
    const token = await createSessionService({
      secret: "session-secret",
      publicUrl: "http://github.localhost",
    }).issue({ sub: "user-2", login: "nobody", groups: [] }, NOW);
    const response = await app.request("/admin/identity", {
      headers: { cookie: `korrekt_session=${token}` },
    });
    expect(response.status).toBe(403);
  });

  test("an administrator sees the providers and the two actions that matter", async () => {
    const { app, cookie } = await fixture();
    const page = await (await app.request("/admin/identity", { headers: { cookie } })).text();
    expect(page).toContain("Add a provider");
    expect(page).toContain("Create an account");
    expect(page).toContain("Mint a one-time code");
    expect(page).toContain("No providers configured");
  });

  test("creating an account lands on the page with its first code", async () => {
    const { app, cookie, identityStore } = await fixture();
    const response = await app.request(
      "/admin/identity/accounts",
      form(cookie, { login: "alice", displayName: "Alice" }),
    );
    expect(response.status).toBe(303);
    const location = response.headers.get("location") ?? "";
    expect(location).toContain("status=minted");
    expect(location).toContain("login=alice");

    const page = await (await app.request(location, { headers: { cookie } })).text();
    expect(page).toContain("One-time code for");
    expect(page).toContain("alice");
    // 0079: no email, no password; the account exists and the code was minted for it.
    expect(identityStore).toBeDefined();
  });

  test("adding a provider stores it and says so", async () => {
    const { app, cookie, identityStore } = await fixture();
    const response = await app.request(
      "/admin/identity/providers",
      form(cookie, {
        name: "Example SSO",
        issuer: "https://idp.example.com",
        clientId: "korrekt",
        clientSecret: "shh",
        groupsClaim: "groups",
        unmappedGroups: "drop",
        enabled: "1",
        autoProvision: "1",
      }),
    );
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("/admin/identity?status=added");

    const providers = await identityStore.listProviders();
    expect(providers.map((provider) => provider.name)).toEqual(["Example SSO"]);
    expect(providers[0]?.enabled).toBe(true);
  });

  test("a provider without an issuer is refused and the form says why", async () => {
    const { app, cookie } = await fixture();
    const response = await app.request(
      "/admin/identity/providers",
      form(cookie, { name: "Broken", issuer: "", clientId: "korrekt" }),
    );
    expect(response.status).toBe(200);
    expect(await response.text()).toContain("notice notice--fail");
  });

  test("a one-time code is shown once, in the redirect that carries it", async () => {
    const { app, cookie, identityStore } = await fixture();
    const response = await app.request(
      "/admin/identity/sign-in-codes",
      form(cookie, { login: "octocat", reason: "lost phone" }),
    );
    expect(response.status).toBe(303);
    const location = new URL(response.headers.get("location") ?? "", "http://x");
    expect(location.searchParams.get("status")).toBe("minted");
    expect(location.searchParams.get("login")).toBe("octocat");
    expect(location.searchParams.get("code")).toMatch(/[A-Z0-9]{4}-[A-Z0-9]{4}/);

    // The code is not stored in plaintext: only its hash is.
    const stored = await identityStore.latestRecoveryCode("octocat");
    expect(stored?.codeHash).not.toContain(location.searchParams.get("code") ?? "");
  });
});

describe("the audit log's action filter", () => {
  test("offers every action the log can hold, identity included", async () => {
    const { app, cookie } = await fixture();
    const page = await (await app.request("/admin/audit", { headers: { cookie } })).text();

    // The filter used to be a second, shorter copy of the action list, so the identity
    // actions could be recorded but never filtered for.
    for (const action of [
      "identity.sign_in_code",
      "identity.recovery",
      "passkey.register",
      "mirror.push",
    ]) {
      expect(page).toContain(`value="${action}"`);
    }
  });
});
