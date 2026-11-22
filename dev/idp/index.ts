#!/usr/bin/env bun
/**
 * A development identity provider (D3, D37-adjacent dev tooling).
 *
 * The OIDC tests stub `fetch`, which proves the verifier but never the flow: a redirect, a
 * form post, a code exchange, a logout that must come back to the right page. This is a
 * real — small — OpenID Provider so the whole round trip can run, in-process in a test and
 * on a port for a developer.
 *
 * It is a development tool. It signs with a key generated at boot, keeps everything in
 * memory, and authenticates nobody. Never run it anywhere but loopback.
 *
 *     bun run idp
 *     KORREKT_OIDC_ISSUER=http://127.0.0.1:8899 KORREKT_OIDC_CLIENT_ID=korrekt \
 *       KORREKT_DEV_LOGIN=0 bun run dev
 */

const DEFAULT_PORT = 8899;

export interface MockIdentity {
  sub: string;
  login: string;
  name?: string;
  email?: string;
  /** `false` is a case the relying party must handle, so the mock can produce it. */
  emailVerified?: boolean;
  groups: string[];
}

export const DEFAULT_IDENTITIES: MockIdentity[] = [
  {
    sub: "user-octocat",
    login: "octocat",
    name: "Octo Cat",
    email: "octocat@example.com",
    emailVerified: true,
    groups: ["korrekt:admin", "korrekt:acme:write"],
  },
  {
    sub: "user-dana",
    login: "dana",
    name: "Dana Scully",
    email: "dana@example.com",
    emailVerified: true,
    groups: ["korrekt:acme:read"],
  },
  {
    sub: "user-nogroups",
    login: "nobody",
    name: "No Groups",
    email: "nobody@example.com",
    emailVerified: true,
    // The IdP that sends no groups at all: the case D36 exists for.
    groups: [],
  },
  {
    sub: "user-unverified",
    login: "unverified",
    name: "Unverified Email",
    email: "unverified@example.com",
    emailVerified: false,
    groups: [],
  },
];

interface AuthCode {
  code: string;
  redirectUri: string;
  clientId: string;
  nonce?: string;
  codeChallenge?: string;
  identity: MockIdentity;
  expiresAt: number;
}

interface Session {
  id: string;
  identity: MockIdentity;
  idToken: string;
  expiresAt: number;
}

export interface MockIdpOptions {
  port?: number;
  issuer?: string;
  clientId?: string;
  clientSecret?: string;
  identities?: MockIdentity[];
  /** Set by tests that assert the code exchange; left empty otherwise. */
  ttlSeconds?: number;
}

export interface MockIdp {
  url: string;
  port: number;
  issuer: string;
  clientId: string;
  /** The last ID token issued, so a test can assert on its claims. */
  lastIdToken(): string | undefined;
  stop(): void;
}

const b64url = (bytes: Uint8Array): string =>
  btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");

const b64urlJson = (value: unknown): string =>
  b64url(new TextEncoder().encode(JSON.stringify(value)));

export async function startMockIdp(options: MockIdpOptions = {}): Promise<MockIdp> {
  const port = options.port ?? 0;
  const clientId = options.clientId ?? "korrekt";
  const clientSecret = options.clientSecret;
  const identities = options.identities ?? DEFAULT_IDENTITIES;
  const ttl = options.ttlSeconds ?? 15 * 60;

  // A key per boot: stable within a run, useless afterwards, which is exactly right for
  // something that never leaves the machine.
  const keys = await crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["sign", "verify"],
  );
  const publicJwk = (await crypto.subtle.exportKey("jwk", keys.publicKey)) as Record<
    string,
    unknown
  >;
  const kid = b64url(crypto.getRandomValues(new Uint8Array(6)));

  const codes = new Map<string, AuthCode>();
  const sessions = new Map<string, Session>();
  let issuer = options.issuer ?? "";
  let lastIdToken: string | undefined;

  async function sign(claims: Record<string, unknown>): Promise<string> {
    const header = b64urlJson({ alg: "RS256", typ: "JWT", kid });
    const payload = b64urlJson(claims);
    const signature = await crypto.subtle.sign(
      "RSASSA-PKCS1-v1_5",
      keys.privateKey,
      new TextEncoder().encode(`${header}.${payload}`),
    );
    return `${header}.${payload}.${b64url(new Uint8Array(signature))}`;
  }

  async function issueTokens(
    identity: MockIdentity,
    nonce: string | undefined,
    includeRefresh: boolean,
  ): Promise<{ idToken: string; accessToken: string; refreshToken?: string }> {
    const now = Math.floor(Date.now() / 1000);
    const accessToken = b64url(crypto.getRandomValues(new Uint8Array(24)));
    const idToken = await sign({
      iss: issuer,
      sub: identity.sub,
      aud: clientId,
      exp: now + ttl,
      iat: now,
      auth_time: now,
      ...(nonce ? { nonce } : {}),
      preferred_username: identity.login,
      ...(identity.name ? { name: identity.name } : {}),
      ...(identity.email ? { email: identity.email } : {}),
      ...(identity.email ? { email_verified: identity.emailVerified ?? true } : {}),
      groups: identity.groups,
    });
    lastIdToken = idToken;
    return {
      idToken,
      accessToken,
      ...(includeRefresh ? { refreshToken: `rt-${crypto.randomUUID()}` } : {}),
    };
  }

  const html = (title: string, body: string): Response =>
    new Response(
      `<!doctype html><meta charset="utf-8"><title>${title}</title>
       <style>
         body { font: 16px/1.5 ui-monospace, monospace; margin: 3rem auto; max-width: 34rem; }
         fieldset { border: 1px solid #ccc; margin-bottom: 1rem; }
         label { display: block; margin: .35rem 0; }
         button { font: inherit; padding: .4rem 1rem; }
         code { background: #f2f2f2; padding: 0 .25rem; }
       </style>
       <h1>${title}</h1>${body}`,
      { headers: { "content-type": "text/html; charset=utf-8" } },
    );

  function identityForm(params: URLSearchParams): Response {
    const rows = identities
      .map(
        (identity) => `<label>
          <input type="radio" name="login" value="${identity.login}"
            ${identity.login === "octocat" ? "checked" : ""}>
          <strong>${identity.login}</strong> — ${identity.name ?? ""}
          <span>groups: <code>${identity.groups.join(" ") || "(none)"}</code></span>
        </label>`,
      )
      .join("");

    const hidden = [...params.entries()]
      .filter(([key]) => key !== "login" && key !== "groups")
      .map(
        ([key, value]) =>
          `<input type="hidden" name="${key}" value="${value.replace(/"/g, "&quot;")}">`,
      )
      .join("");

    return html(
      "Sign in",
      `<form method="post" action="/authorize">
         ${hidden}
         <fieldset><legend>Choose an identity</legend>${rows}</fieldset>
         <label>Groups override <input name="groups" placeholder="korrekt:acme:read, ..."></label>
         <button type="submit">Continue</button>
       </form>`,
    );
  }

  function redirectWith(redirectUri: string, params: Record<string, string | undefined>): Response {
    const url = new URL(redirectUri);
    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined) url.searchParams.set(key, value);
    }
    return Response.redirect(url.toString(), 302);
  }

  function verifierMatches(code: AuthCode, verifier: string | undefined): boolean {
    if (!code.codeChallenge) return true;
    if (!verifier) return false;
    // S256 only: the client Korrekt sends always uses it, and a mock that accepts `plain`
    // would hide a regression.
    const digest = new Bun.CryptoHasher("sha256").update(verifier).digest();
    return b64url(new Uint8Array(digest)) === code.codeChallenge;
  }

  const server = Bun.serve({
    // Loopback by default: this provider authenticates nobody. A container needs 0.0.0.0
    // to be reachable through the published port.
    hostname: process.env.IDP_BIND ?? "127.0.0.1",
    port,
    async fetch(request) {
      const url = new URL(request.url);
      if (!issuer) issuer = `http://127.0.0.1:${server.port}`;

      if (url.pathname === "/.well-known/openid-configuration") {
        return Response.json({
          issuer,
          authorization_endpoint: `${issuer}/authorize`,
          token_endpoint: `${issuer}/token`,
          userinfo_endpoint: `${issuer}/userinfo`,
          jwks_uri: `${issuer}/jwks`,
          end_session_endpoint: `${issuer}/logout`,
          response_types_supported: ["code"],
          subject_types_supported: ["public"],
          id_token_signing_alg_values_supported: ["RS256"],
          scopes_supported: ["openid", "profile", "email"],
          token_endpoint_auth_methods_supported: clientSecret ? ["client_secret_post"] : ["none"],
          code_challenge_methods_supported: ["S256"],
          claims_supported: [
            "sub",
            "iss",
            "aud",
            "exp",
            "iat",
            "nonce",
            "preferred_username",
            "name",
            "email",
            "email_verified",
            "groups",
          ],
        });
      }

      if (url.pathname === "/jwks") {
        return Response.json({ keys: [{ ...publicJwk, kid, use: "sig", alg: "RS256" }] });
      }

      if (url.pathname === "/authorize" && request.method === "GET") {
        const params = url.searchParams;
        if (params.get("client_id") !== clientId) {
          return new Response("unknown client", { status: 400 });
        }
        const redirectUri = params.get("redirect_uri");
        if (!redirectUri) return new Response("redirect_uri is required", { status: 400 });

        // A silent renew asks the IdP to answer without a UI. With no session that is
        // `login_required`, which is the failure the relying party has to handle.
        if (params.get("prompt") === "none") {
          const session = sessions.get(
            request.headers.get("cookie")?.match(/idp_session=([^;]+)/)?.[1] ?? "",
          );
          if (!session)
            return redirectWith(redirectUri, {
              error: "login_required",
              state: params.get("state") ?? "",
            });
          const code = crypto.randomUUID();
          codes.set(code, {
            code,
            redirectUri,
            clientId,
            nonce: params.get("nonce") ?? undefined,
            codeChallenge: params.get("code_challenge") ?? undefined,
            identity: session.identity,
            expiresAt: Math.floor(Date.now() / 1000) + 120,
          });
          return redirectWith(redirectUri, { code, state: params.get("state") ?? "" });
        }

        return identityForm(params);
      }

      if (url.pathname === "/authorize" && request.method === "POST") {
        const form = new URLSearchParams(await request.text());
        const redirectUri = form.get("redirect_uri");
        if (!redirectUri) return new Response("redirect_uri is required", { status: 400 });

        const login = form.get("login") ?? "";
        const base = identities.find((identity) => identity.login === login);
        if (!base) return redirectWith(redirectUri, { error: "access_denied" });

        const override = (form.get("groups") ?? "").trim();
        const identity: MockIdentity = {
          ...base,
          groups: override
            ? override
                .split(",")
                .map((group) => group.trim())
                .filter(Boolean)
            : base.groups,
        };

        const code = crypto.randomUUID();
        codes.set(code, {
          code,
          redirectUri,
          clientId,
          nonce: form.get("nonce") ?? undefined,
          codeChallenge: form.get("code_challenge") ?? undefined,
          identity,
          expiresAt: Math.floor(Date.now() / 1000) + 120,
        });

        // A session cookie is what makes `prompt=none` succeed later.
        const sessionId = crypto.randomUUID();
        const tokens = await issueTokens(identity, form.get("nonce") ?? undefined, true);
        sessions.set(sessionId, {
          id: sessionId,
          identity,
          idToken: tokens.idToken,
          expiresAt: Math.floor(Date.now() / 1000) + 3600,
        });

        const response = redirectWith(redirectUri, {
          code,
          state: form.get("state") ?? "",
        });
        response.headers.append(
          "set-cookie",
          `idp_session=${sessionId}; Path=/; HttpOnly; SameSite=Lax`,
        );
        return response;
      }

      if (url.pathname === "/token" && request.method === "POST") {
        const form = new URLSearchParams(await request.text());
        const grant = form.get("grant_type");

        if (clientSecret && form.get("client_secret") !== clientSecret) {
          return Response.json({ error: "invalid_client" }, { status: 401 });
        }

        if (grant === "refresh_token") {
          const session = [...sessions.values()].find((candidate) => candidate.idToken);
          if (!session) return Response.json({ error: "invalid_grant" }, { status: 400 });
          const tokens = await issueTokens(session.identity, undefined, true);
          return Response.json({
            access_token: tokens.accessToken,
            token_type: "Bearer",
            expires_in: ttl,
            id_token: tokens.idToken,
            ...(tokens.refreshToken ? { refresh_token: tokens.refreshToken } : {}),
          });
        }

        if (grant !== "authorization_code") {
          return Response.json({ error: "unsupported_grant_type" }, { status: 400 });
        }

        const code = codes.get(form.get("code") ?? "");
        if (!code) return Response.json({ error: "invalid_grant" }, { status: 400 });
        if (code.expiresAt < Math.floor(Date.now() / 1000)) {
          codes.delete(code.code);
          return Response.json({ error: "invalid_grant" }, { status: 400 });
        }
        if (code.redirectUri !== form.get("redirect_uri")) {
          return Response.json({ error: "invalid_grant" }, { status: 400 });
        }
        if (!verifierMatches(code, form.get("code_verifier") ?? undefined)) {
          return Response.json({ error: "invalid_grant" }, { status: 400 });
        }

        codes.delete(code.code);

        const accessToken = b64url(crypto.getRandomValues(new Uint8Array(24)));
        sessions.set(`at-${accessToken}`, {
          id: `at-${accessToken}`,
          identity: code.identity,
          idToken: "",
          expiresAt: Math.floor(Date.now() / 1000) + ttl,
        });
        const tokens = await issueTokens(code.identity, code.nonce, true);

        return Response.json({
          access_token: accessToken,
          token_type: "Bearer",
          expires_in: ttl,
          scope: "openid profile email",
          id_token: tokens.idToken,
          refresh_token: tokens.refreshToken,
        });
      }

      if (url.pathname === "/userinfo") {
        const token = /^Bearer (.+)$/i.exec(request.headers.get("authorization") ?? "")?.[1];
        const session = token ? sessions.get(`at-${token}`) : undefined;
        if (!session) return new Response("unauthorized", { status: 401 });
        const { identity } = session;
        return Response.json({
          sub: identity.sub,
          preferred_username: identity.login,
          ...(identity.name ? { name: identity.name } : {}),
          ...(identity.email ? { email: identity.email } : {}),
          ...(identity.email ? { email_verified: identity.emailVerified ?? true } : {}),
          groups: identity.groups,
        });
      }

      if (url.pathname === "/logout") {
        const target = url.searchParams.get("post_logout_redirect_uri") ?? "/";
        const sessionId = request.headers.get("cookie")?.match(/idp_session=([^;]+)/)?.[1];
        if (sessionId) sessions.delete(sessionId);
        const response = Response.redirect(target, 302);
        response.headers.append("set-cookie", "idp_session=; Path=/; Max-Age=0");
        return response;
      }

      return new Response("not found", { status: 404 });
    },
  });

  if (!issuer) issuer = `http://127.0.0.1:${server.port}`;

  return {
    url: `http://127.0.0.1:${server.port}`,
    port: server.port ?? port,
    issuer,
    clientId,
    lastIdToken: () => lastIdToken,
    stop: () => server.stop(true),
  };
}

if (import.meta.main) {
  const port = Number(process.env.IDP_PORT ?? DEFAULT_PORT);
  const idp = await startMockIdp({
    port,
    ...(process.env.IDP_ISSUER ? { issuer: process.env.IDP_ISSUER } : {}),
    ...(process.env.IDP_CLIENT_ID ? { clientId: process.env.IDP_CLIENT_ID } : {}),
    ...(process.env.IDP_CLIENT_SECRET ? { clientSecret: process.env.IDP_CLIENT_SECRET } : {}),
  });
  console.log(`dev identity provider: ${idp.url} (issuer ${idp.issuer}, client ${idp.clientId})`);
  console.log("identities: octocat, dana, nobody (no groups), unverified");
}
