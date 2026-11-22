import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Hono } from "hono";

import { createOidcService, type OidcService } from "../src/auth/oidc";
import { b64urlEncode, verifyJwt, type JwkSet } from "../src/auth/jwt";
import { createSealedStore } from "../src/auth/sealed";
import { createSessionService } from "../src/auth/session";
import type { ApiDeps, ApiEnv } from "../src/api/v3/helpers";
import { createJsonlStore } from "../src/store/store";
import { createWeb } from "../src/web";

const NOW = 1_800_000_000;
const CLIENT_ID = "korrekt-test";
const enc = new TextEncoder();

let keys: CryptoKeyPair;
let publicJwk: Record<string, unknown>;
let issuer = "";
let nextNonce = "";
let server: ReturnType<typeof Bun.serve>;

async function sign(claims: Record<string, unknown>, options: { alg?: string; kid?: string } = {}) {
  const header = { alg: options.alg ?? "EdDSA", typ: "JWT", kid: options.kid ?? "test-key" };
  const head = b64urlEncode(enc.encode(JSON.stringify(header)));
  const body = b64urlEncode(enc.encode(JSON.stringify(claims)));
  const signature = await crypto.subtle.sign(
    "Ed25519" as never,
    keys.privateKey,
    enc.encode(`${head}.${body}`),
  );
  return `${head}.${body}.${b64urlEncode(new Uint8Array(signature))}`;
}

beforeAll(async () => {
  keys = (await crypto.subtle.generateKey({ name: "Ed25519" } as never, true, [
    "sign",
    "verify",
  ])) as CryptoKeyPair;
  publicJwk = (await crypto.subtle.exportKey("jwk", keys.publicKey)) as Record<string, unknown>;
  publicJwk.kid = "test-key";
  publicJwk.alg = "EdDSA";
  publicJwk.use = "sig";

  server = Bun.serve({
    port: 0,
    fetch: async (request) => {
      const url = new URL(request.url);
      if (url.pathname === "/.well-known/openid-configuration") {
        return Response.json({
          issuer,
          authorization_endpoint: `${issuer}/authorize`,
          token_endpoint: `${issuer}/token`,
          jwks_uri: `${issuer}/jwks`,
        });
      }
      if (url.pathname === "/jwks") return Response.json({ keys: [publicJwk] });
      if (url.pathname === "/token" && request.method === "POST") {
        const form = new URLSearchParams(await request.text());
        if (form.get("code") !== "good-code") {
          return Response.json({ error: "invalid_grant" }, { status: 400 });
        }
        const idToken = await sign({
          iss: issuer,
          aud: CLIENT_ID,
          sub: "user-42",
          exp: NOW + 300,
          iat: NOW,
          nonce: nextNonce,
          preferred_username: "octocat",
          name: "Octo Cat",
          email: "octo@example.com",
          groups: ["korrekt:acme:write", "korrekt:acme:read"],
        });
        return Response.json({ access_token: "access", id_token: idToken, token_type: "Bearer" });
      }
      return new Response("not found", { status: 404 });
    },
  });
  issuer = `http://127.0.0.1:${server.port}`;
});

afterAll(() => {
  server.stop(true);
});

function oidc(): OidcService {
  return createOidcService({
    issuer,
    clientId: CLIENT_ID,
    clientSecret: undefined,
    groupsClaim: "groups",
    publicUrl: "http://github.localhost",
    now: () => NOW,
  });
}

describe("jwt verification", () => {
  test("accepts a correctly signed token and returns its claims", async () => {
    const token = await sign({
      iss: issuer,
      aud: CLIENT_ID,
      sub: "user-42",
      exp: NOW + 60,
      iat: NOW,
      nonce: "n",
    });
    const result = await verifyJwt(token, {
      issuer,
      audience: CLIENT_ID,
      jwks: { keys: [publicJwk] },
      now: NOW,
      nonce: "n",
    });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.claims.sub).toBe("user-42");
  });

  test("rejects a changed body, wrong audience, expiry and nonce", async () => {
    const valid = await sign({
      iss: issuer,
      aud: CLIENT_ID,
      sub: "user-42",
      exp: NOW + 60,
      iat: NOW,
      nonce: "n",
    });
    const [head, , signature] = valid.split(".");
    const tampered = `${head}.${b64urlEncode(enc.encode(JSON.stringify({ iss: issuer, aud: CLIENT_ID, sub: "admin", exp: NOW + 60 })))}.${signature}`;

    const base = { issuer, audience: CLIENT_ID, jwks: { keys: [publicJwk] }, now: NOW };
    expect((await verifyJwt(tampered, base)).ok).toBe(false);
    expect(
      (
        await verifyJwt(
          await sign({ iss: issuer, aud: "other", sub: "u", exp: NOW + 60, nonce: "n" }),
          base,
        )
      ).ok,
    ).toBe(false);
    expect(
      (
        await verifyJwt(
          await sign({ iss: issuer, aud: CLIENT_ID, sub: "u", exp: NOW - 1, nonce: "n" }),
          base,
        )
      ).ok,
    ).toBe(false);
    expect((await verifyJwt(valid, { ...base, nonce: "different" })).ok).toBe(false);
  });

  test("refuses unsigned and shared-secret algorithms", async () => {
    const claims = b64urlEncode(enc.encode(JSON.stringify({ iss: issuer, aud: CLIENT_ID })));
    const none = `${b64urlEncode(enc.encode(JSON.stringify({ alg: "none" })))}.${claims}.`;
    const hs = `${b64urlEncode(enc.encode(JSON.stringify({ alg: "HS256" })))}.${claims}.${b64urlEncode(enc.encode("x"))}`;
    const base = { issuer, audience: CLIENT_ID, jwks: { keys: [publicJwk] }, now: NOW };
    expect((await verifyJwt(none, base)).ok).toBe(false);
    expect((await verifyJwt(hs, base)).ok).toBe(false);
  });

  test("refuses a key id that is not in the set", async () => {
    const token = await sign(
      { iss: issuer, aud: CLIENT_ID, sub: "u", exp: NOW + 60 },
      { kid: "other" },
    );
    const result = await verifyJwt(token, {
      issuer,
      audience: CLIENT_ID,
      jwks: { keys: [publicJwk] } satisfies JwkSet,
      now: NOW,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe("no matching key");
  });
});

describe("oidc service", () => {
  test("builds an authorization URL with state, nonce and PKCE", async () => {
    const url = new URL(
      await oidc().authorizationUrl({ state: "s", nonce: "n", verifier: "v".repeat(43) }),
    );
    expect(url.pathname).toBe("/authorize");
    expect(url.searchParams.get("client_id")).toBe(CLIENT_ID);
    expect(url.searchParams.get("state")).toBe("s");
    expect(url.searchParams.get("nonce")).toBe("n");
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("code_challenge")).not.toBe("v".repeat(43));
  });

  test("exchanges a code and maps claims to an identity", async () => {
    nextNonce = "nonce-1";
    const service = oidc();
    const idToken = await service.exchangeCode({ code: "good-code", verifier: "v" });
    const identity = await service.verifyIdToken(idToken, "nonce-1");
    expect(identity).toEqual({
      sub: "user-42",
      login: "octocat",
      name: "Octo Cat",
      email: "octo@example.com",
      groups: ["korrekt:acme:write", "korrekt:acme:read"],
    });
    expect(await service.verifyIdToken(idToken, "wrong")).toBeUndefined();
  });

  test("fails closed when the token endpoint refuses the code", async () => {
    await expect(oidc().exchangeCode({ code: "bad", verifier: "v" })).rejects.toThrow();
  });
});

describe("oidc browser flow", () => {
  test("signs in through the provider and issues a session", async () => {
    const session = createSessionService({
      secret: "session-secret",
      publicUrl: "http://github.localhost",
    });
    const api = new Hono<ApiEnv>();
    api.get("/user", (c) => c.json({ login: "octocat" }));
    api.get("/user/repos", (c) => c.json([]));

    // A sign-in writes a session and an audit record; with audit fail-closed (0038), a
    // fixture without a store is not a valid deployment and now fails loudly.
    const dataDir = mkdtempSync(join(tmpdir(), "korrekt-oidc-"));
    const store = createJsonlStore({ dataDir, lock: false });
    const web = createWeb({
      api,
      deps: { store } as unknown as ApiDeps,
      session,
      sessionSecret: "session-secret",
      devLogin: false,
      oidc: oidc(),
      tokenSecret: "token-secret",
      publicUrl: "http://github.localhost",
      now: () => NOW,
    });

    const login = await web.request("/login");
    expect(login.status).toBe(302);
    const location = new URL(login.headers.get("location") ?? "");
    const state = location.searchParams.get("state") ?? "";
    nextNonce = location.searchParams.get("nonce") ?? "";

    const stateCookie = (login.headers.getSetCookie?.() ?? [])
      .find((cookie) => cookie.startsWith("korrekt_oidc_state="))
      ?.split(";")[0];
    expect(stateCookie).toBeDefined();

    const callback = await web.request(
      `/login/callback?code=good-code&state=${encodeURIComponent(state)}`,
      { headers: { cookie: stateCookie ?? "" } },
    );
    expect(callback.status).toBe(303);
    expect(callback.headers.get("location")).toBe("/");

    const cookies = callback.headers.getSetCookie?.() ?? [];
    const sessionCookie = cookies
      .find((cookie) => cookie.startsWith("korrekt_session="))
      ?.split(";")[0];
    expect(sessionCookie).toBeDefined();

    const home = await web.request("/", { headers: { cookie: sessionCookie ?? "" } });
    expect(home.status).toBe(200);
    const body = await home.text();
    expect(body).toContain("octocat");
    expect(body).toContain("Repositories");
  });

  test("a state mismatch does not exchange the code", async () => {
    const session = createSessionService({ secret: "s", publicUrl: "http://github.localhost" });
    const web = createWeb({
      api: new Hono<ApiEnv>(),
      deps: {} as ApiDeps,
      session,
      sessionSecret: "s",
      devLogin: false,
      oidc: oidc(),
      tokenSecret: "t",
      publicUrl: "http://github.localhost",
      now: () => NOW,
    });

    const login = await web.request("/login");
    const stateCookie = (login.headers.getSetCookie?.() ?? [])
      .find((cookie) => cookie.startsWith("korrekt_oidc_state="))
      ?.split(";")[0];
    const callback = await web.request("/login/callback?code=good-code&state=wrong", {
      headers: { cookie: stateCookie ?? "" },
    });
    expect(callback.status).toBe(400);
    expect(await callback.text()).toContain("state did not match");
  });

  test("a cancelled round trip says so, and still offers a way home", async () => {
    const session = createSessionService({ secret: "s", publicUrl: "http://github.localhost" });
    const web = createWeb({
      api: new Hono<ApiEnv>(),
      deps: {} as ApiDeps,
      session,
      sessionSecret: "s",
      devLogin: false,
      oidc: oidc(),
      tokenSecret: "t",
      publicUrl: "http://github.localhost",
      now: () => NOW,
    });

    const callback = await web.request("/login/callback?error=access_denied");
    expect(callback.status).toBe(400);
    const body = await callback.text();
    // Cancel on the provider's consent screen is the person's decision, not a refusal.
    expect(body).toContain("Sign-in was cancelled");
    expect(body).not.toContain("refused sign-in");
    expect(body).toContain('aria-label="Leave sign-in"');
  });
});

describe("sealed state", () => {
  test("round-trips and refuses tampering or expiry", async () => {
    const sealed = createSealedStore("secret");
    const token = await sealed.seal({ state: "s" }, NOW, 60);
    expect(await sealed.open(token ?? "", NOW + 1)).toEqual({ state: "s" });
    expect(await sealed.open(`${token}x`, NOW + 1)).toBeUndefined();
    expect(await sealed.open(token ?? "", NOW + 61)).toBeUndefined();
  });
});
