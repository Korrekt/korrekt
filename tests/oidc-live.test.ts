import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createApp } from "../src/app";
import { createOidcService } from "../src/auth/oidc";
import { createSessionService } from "../src/auth/session";
import type { ApiDeps } from "../src/api/v3/helpers";
import { createJsonlStore } from "../src/store/store";
import { startMockIdp, type MockIdp } from "../dev/idp";

/**
 * The whole sign-in flow against a real provider, in-process: discovery, the authorize
 * form, the form post, the code exchange, ID-token verification, and the session.
 *
 * `tests/oidc.test.ts` stubs `fetch` and proves the verifier. This proves the flow — the
 * redirect, the form, the cookie — which is where a relying party actually breaks.
 */

const NOW = 1_700_000_000;
const dirs: string[] = [];
const idps: MockIdp[] = [];

afterEach(() => {
  for (const idp of idps.splice(0)) idp.stop();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

async function mount() {
  const idp = await startMockIdp();
  idps.push(idp);

  const dir = mkdtempSync(join(tmpdir(), "korrekt-oidc-live-"));
  dirs.push(dir);
  const store = createJsonlStore({ dataDir: dir, lock: false });
  const session = createSessionService({
    secret: "session-secret",
    publicUrl: "http://github.localhost",
  });

  const oidc = createOidcService({
    issuer: idp.issuer,
    clientId: idp.clientId,
    clientSecret: undefined,
    groupsClaim: "groups",
    publicUrl: "http://github.localhost",
  });

  const app = createApp({
    hooksUrl: "http://app:3000/api/enroute/hooks",
    getHookPublicKey: () => undefined,
    now: () => NOW,
    authorize: { tokenSecret: "token-secret" },
    web: {
      // The web tier calls its own API, and the API verifies the token secret: a stub
      // without one answers 500 to every call, which now surfaces instead of being
      // rendered as an empty page.
      deps: {
        store,
        publicUrl: "http://github.localhost",
        apiBaseUrl: "http://api.github.localhost",
        tokenSecret: "token-secret",
        registry: { keys: () => [], ready: () => true, lastError: () => undefined },
        enroute: {},
        now: () => NOW,
      } as unknown as ApiDeps,
      session,
      sessionSecret: "session-secret",
      devLogin: false,
      oidc,
      tokenSecret: "token-secret",
      publicUrl: "http://github.localhost",
      now: () => NOW,
    },
  });

  return { app, idp, store };
}

/** Follows the login page → provider → callback round trip and returns the session cookie. */
async function signIn(
  app: ReturnType<typeof mount> extends Promise<infer T>
    ? T extends { app: infer A }
      ? A
      : never
    : never,
  login: string,
  groups?: string,
) {
  const start = await app.request("/login", { redirect: "manual" });
  expect(start.status).toBe(302);

  const authorizeUrl = new URL(start.headers.get("location") ?? "");
  const state = authorizeUrl.searchParams.get("state") ?? "";
  expect(state).not.toBe("");

  const stateCookie = (start.headers.getSetCookie?.() ?? [])
    .find((cookie) => cookie.startsWith("korrekt_oidc_state="))
    ?.split(";")[0];
  expect(stateCookie).toBeDefined();

  // The provider shows its form; the hidden fields are the query it was given.
  const form = await fetch(authorizeUrl);
  expect(form.status).toBe(200);
  const page = await form.text();
  expect(page).toContain("Choose an identity");

  const body = new URLSearchParams();
  for (const [key, value] of authorizeUrl.searchParams) body.set(key, value);
  body.set("login", login);
  if (groups !== undefined) body.set("groups", groups);

  const approved = await fetch(`${authorizeUrl.origin}/authorize`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: body.toString(),
    redirect: "manual",
  });
  expect(approved.status).toBe(302);

  const callbackUrl = new URL(approved.headers.get("location") ?? "");
  expect(callbackUrl.searchParams.get("code")).toBeTruthy();

  const callback = await app.request(
    `/login/callback?code=${callbackUrl.searchParams.get("code")}&state=${encodeURIComponent(
      callbackUrl.searchParams.get("state") ?? "",
    )}`,
    { headers: { cookie: stateCookie ?? "" }, redirect: "manual" },
  );

  return { callback, stateCookie: stateCookie ?? "" };
}

describe("sign-in against a real provider", () => {
  test("discovers, posts the form, exchanges the code and issues a session", async () => {
    const { app, idp } = await mount();
    const { callback } = await signIn(app, "octocat");
    expect(callback.status).toBe(303);
    expect(callback.headers.get("location")).toBe("/");

    const sessionCookie = (callback.headers.getSetCookie?.() ?? [])
      .find((cookie) => cookie.startsWith("korrekt_session="))
      ?.split(";")[0];
    expect(sessionCookie).toBeDefined();

    const home = await app.request("/", { headers: { cookie: sessionCookie ?? "" } });
    expect(home.status).toBe(200);
    expect(await home.text()).toContain("octocat");

    // The ID token is a real RS256 signature over the claims Korrekt expects.
    expect(idp.lastIdToken()).toContain(".");
  });

  test("an identity provider that sends no groups is a normal sign-in", async () => {
    const { app } = await mount();
    const { callback } = await signIn(app, "nobody");
    expect(callback.headers.get("location")).toBe("/");
    const sessionCookie = (callback.headers.getSetCookie?.() ?? [])
      .find((cookie) => cookie.startsWith("korrekt_session="))
      ?.split(";")[0];
    expect(sessionCookie).toBeDefined();
  });

  test("refuses an address the provider says is unverified", async () => {
    const { app } = await mount();
    const { callback } = await signIn(app, "unverified");
    expect(callback.status).toBe(403);
    expect(await callback.text()).toContain("unverified");
    expect(
      (callback.headers.getSetCookie?.() ?? []).some((cookie) =>
        cookie.startsWith("korrekt_session="),
      ),
    ).toBe(false);
  });

  test("prompt=none without a provider session answers login_required", async () => {
    const idp = await startMockIdp();
    idps.push(idp);

    const url = new URL(`${idp.issuer}/authorize`);
    url.searchParams.set("client_id", idp.clientId);
    url.searchParams.set("redirect_uri", "http://github.localhost/login/callback");
    url.searchParams.set("response_type", "code");
    url.searchParams.set("state", "s-1");
    url.searchParams.set("prompt", "none");

    const response = await fetch(url, { redirect: "manual" });
    expect(response.status).toBe(302);
    const location = new URL(response.headers.get("location") ?? "");
    expect(location.searchParams.get("error")).toBe("login_required");
  });

  test("the end-session endpoint comes back to where we asked", async () => {
    const idp = await startMockIdp();
    idps.push(idp);

    const oidc = createOidcService({
      issuer: idp.issuer,
      clientId: idp.clientId,
      clientSecret: undefined,
      groupsClaim: "groups",
      publicUrl: "http://github.localhost",
    });

    const url = await oidc.logoutUrl({
      postLogoutRedirectUri: "http://github.localhost/",
    });
    expect(url).toBeDefined();
    const logout = new URL(url ?? "");
    expect(logout.pathname).toBe("/logout");
    expect(logout.searchParams.get("post_logout_redirect_uri")).toBe("http://github.localhost/");

    const response = await fetch(logout, { redirect: "manual" });
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe("http://github.localhost/");
  });
});
