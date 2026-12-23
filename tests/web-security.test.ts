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

async function fixture(passkeys: Array<{ id: string; name: string }> = []) {
  const dir = mkdtempSync(join(tmpdir(), "korrekt-web-security-"));
  dirs.push(dir);
  const store = createJsonlStore({ dataDir: dir, lock: false });

  await store.users.put({ id: "octocat", version: 1, login: "octocat", updatedAt: NOW }, 0);

  const identityStore = createMemoryIdentityStore();
  for (const passkey of passkeys) {
    await identityStore.putPasskey({
      id: passkey.id,
      login: "octocat",
      name: passkey.name,
      publicKey: "unused-in-this-test",
      counter: 0,
      createdAt: NOW,
    });
  }
  // The API's identity routes read the service off the store, exactly as boot does.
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
    api: {
      deps,
      apiHost: "api.github.localhost",
      publicUrl: "http://github.localhost",
    },
    web: {
      deps,
      session,
      sessionSecret: "session-secret",
      tokenSecret: "test-secret",
      publicUrl: "http://github.localhost",
      now: () => NOW,
    },
  });

  const token = await session.issue({ sub: "user-1", login: "octocat", groups: [] }, NOW);
  if (!token) throw new Error("the session service is not enabled");

  return { app, cookie: `korrekt_session=${token}`, identityStore };
}

describe("the security settings page", () => {
  test("a signed-out visitor is sent to the sign-in page", async () => {
    const { app } = await fixture();
    const response = await app.request("/settings/security");
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("/login");
  });

  test("lists the passkeys this account has, and offers to remove each one", async () => {
    const { app, cookie } = await fixture([{ id: "cred-1", name: "Laptop" }]);

    const response = await app.request("/settings/security", { headers: { cookie } });
    expect(response.status).toBe(200);

    const page = await response.text();
    expect(page).toContain("Laptop");
    expect(page).toContain('href="/settings/security/passkeys/delete?id=cred-1"');
    // The browser ceremony is the only way to add one, so the page must carry it.
    expect(page).toContain("parseCreationOptionsFromJSON");
  });

  test("the rail is grouped, and the account can be reached from it and deleted there", async () => {
    const { app, cookie } = await fixture();
    const page = await (await app.request("/settings/security", { headers: { cookie } })).text();

    // README, Settings: Account, Access, Danger. A flat list was the drift.
    expect(page).toContain("Account");
    expect(page).toContain("Access");
    expect(page).toContain("Danger");
    // Below 900px the rail is display:none; the disclosure is what keeps it reachable.
    expect(page).toContain('class="filter-toggle"');
    expect(page).toContain('href="/settings/delete"');

    // The rail item used to open nothing: the endpoint existed, no page did.
    const target = await app.request("/settings/delete", { headers: { cookie } });
    expect(target.status).toBe(200);
    const confirmation = await target.text();
    expect(confirmation).toContain("Delete my account");
    expect(confirmation).toContain('action="/settings/delete"');
    expect(confirmation).toContain('name="confirm"');
  });

  test("says so plainly when there are none", async () => {
    const { app, cookie } = await fixture();
    const page = await (await app.request("/settings/security", { headers: { cookie } })).text();
    expect(page).toContain("No passkeys yet.");
  });

  test("a passkey removal is confirmed on its own page", async () => {
    const { app, cookie } = await fixture([{ id: "cred-1", name: "Laptop" }]);

    const response = await app.request("/settings/security/passkeys/delete?id=cred-1", {
      headers: { cookie },
    });
    expect(response.status).toBe(200);
    const page = await response.text();
    expect(page).toContain("Remove Laptop");
    expect(page).toContain("btn btn--danger");
    expect(page).toContain('name="confirm" value="1"');
  });

  test("a passkey removal without confirmation changes nothing", async () => {
    const { app, cookie, identityStore } = await fixture([{ id: "cred-1", name: "Laptop" }]);

    const response = await app.request("/settings/security/passkeys/delete", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: "id=cred-1",
    });
    expect(response.status).toBe(422);
    expect(await identityStore.listPasskeys("octocat")).toHaveLength(1);
  });

  test("removing a passkey deletes it and returns to the list", async () => {
    const { app, cookie, identityStore } = await fixture([{ id: "cred-1", name: "Laptop" }]);

    const response = await app.request("/settings/security/passkeys/delete", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: "id=cred-1&confirm=1",
    });
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("/settings/security?status=removed");
    expect(await identityStore.listPasskeys("octocat")).toEqual([]);
  });

  test("mints a one-time code for another device, shown once", async () => {
    const { app, cookie } = await fixture();

    const response = await app.request("/settings/security/sign-in-code", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: "",
    });
    expect(response.status).toBe(200);
    const page = await response.text();
    expect(page).toContain("Your one-time code:");
    expect(page).toMatch(/[A-Z2-9]{4}(-[A-Z2-9]{4}){3}/);
    expect(page).toContain("Expires at");
  });

  test("a signed-out request for a code is sent to the sign-in page", async () => {
    const { app } = await fixture();
    const response = await app.request("/settings/security/sign-in-code", { method: "POST" });
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("/login");
  });

  test("a removal that did not happen says so instead of pretending", async () => {
    const { app, cookie } = await fixture([{ id: "cred-1", name: "Laptop" }]);

    const response = await app.request("/settings/security/passkeys/delete", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      // An id that is not this account's: the API refuses, and the page must not claim
      // success just because that id is absent from the list afterwards.
      body: "id=cred-other&confirm=1",
    });
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("/settings/security?status=refused");
  });
});

describe("the content security policy", () => {
  test("a page carries the policy and the API answer does not", async () => {
    const { app, cookie } = await fixture();

    const page = await app.request("/settings/security", { headers: { cookie } });
    expect(page.headers.get("content-security-policy")).toContain("default-src 'self'");

    const api = await app.request("/api/v3/user");
    expect(api.headers.get("content-security-policy")).toBeNull();
  });
});
