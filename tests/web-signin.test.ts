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
    throw new Error("the forge is not needed for sign-in");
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

interface Delivered {
  to: string;
  code: string;
}

async function fixture(options: { emailSignIn?: boolean } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "korrekt-web-signin-"));
  dirs.push(dir);
  const store = createJsonlStore({ dataDir: dir, lock: false });
  await store.users.put(
    {
      id: "octocat",
      version: 1,
      login: "octocat",
      email: "octo@example.com",
      updatedAt: NOW,
    },
    0,
  );

  const delivered: Delivered[] = [];
  attachIdentity(
    store,
    createIdentityService({
      store,
      identity: createMemoryIdentityStore(),
      now: () => NOW,
      publicUrl: "http://github.localhost",
      deliver: (message) => {
        delivered.push({ to: message.to, code: message.code });
      },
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
      devLogin: false,
      tokenSecret: "test-secret",
      publicUrl: "http://github.localhost",
      now: () => NOW,
      emailSignIn: options.emailSignIn ?? true,
    },
  });

  return { app, delivered };
}

function form(body: Record<string, string>) {
  return {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(body).toString(),
  };
}

describe("signing in without a password", () => {
  test("the page offers an emailed code and a passkey", async () => {
    const { app } = await fixture();
    const page = await (await app.request("/login")).text();
    expect(page).toContain("Email me a code");
    expect(page).toContain("Sign in with a passkey");
    // Both are optional deployments; neither may be advertised as required.
    expect(page).not.toContain("Browser sign-in needs an OIDC issuer.");
  });

  test("with no mailbox configured the email form is not offered", async () => {
    const { app } = await fixture({ emailSignIn: false });
    const page = await (await app.request("/login")).text();
    expect(page).not.toContain("Email me a code");
    expect(page).toContain("Sign in with a passkey");
  });

  test("asking for a code sends one and then asks for it", async () => {
    const { app, delivered } = await fixture();
    const response = await app.request("/login/email", form({ login: "octocat" }));

    expect(response.status).toBe(200);
    expect(delivered.map((message) => message.to)).toEqual(["octo@example.com"]);
    const page = await response.text();
    expect(page).toContain('action="/login/email/verify"');
    expect(page).toContain("octocat");
  });

  test("an account that does not exist gets the same page and no mail", async () => {
    const { app, delivered } = await fixture();
    const response = await app.request("/login/email", form({ login: "nobody" }));

    expect(response.status).toBe(200);
    expect(delivered).toEqual([]);
    // The wording never confirms or denies that an account exists.
    const page = await response.text();
    expect(page).toContain("If that account has a verified address");
    expect(page).not.toContain("No such user");
  });

  test("the right code signs you in and the wrong one does not", async () => {
    const { app, delivered } = await fixture();
    await app.request("/login/email", form({ login: "octocat" }));
    const code = delivered[0]?.code ?? "";
    expect(code).not.toBe("");

    const wrong = await app.request(
      "/login/email/verify",
      form({ login: "octocat", code: "0000-0000" }),
    );
    expect(wrong.headers.getSetCookie?.() ?? []).toEqual([]);
    expect(await wrong.text()).toContain("wrong or has expired");

    const right = await app.request("/login/email/verify", form({ login: "octocat", code }));
    expect(right.status).toBe(303);
    const cookies = right.headers.getSetCookie?.() ?? [];
    expect(cookies.some((cookie) => cookie.startsWith("korrekt_session="))).toBe(true);
  });

  test("the passkey ceremony is reachable from the browser, and answers JSON", async () => {
    const { app } = await fixture();
    const response = await app.request(
      "/login/passkey/options",
      form({}),
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as { challengeId?: string; options?: unknown };
    expect(typeof body.challengeId).toBe("string");
    expect(body.options).toBeDefined();
  });
});
