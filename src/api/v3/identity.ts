/**
 * Identity routes (0003).
 *
 * Two registrations, because they live on opposite sides of authentication:
 *
 *   - `registerIdentityRoutes(api, deps)` — the authenticated tier: managing your own
 *     passkeys, and the administrator's provider, settings and recovery routes. It is
 *     called from `createApiV3` beside the other `register*Routes` calls.
 *   - `createIdentityPublicRouter(deps)` — the ceremonies a signed-out person needs:
 *     passkey assertion, email code sign-in, recovery, and each OIDC provider's
 *     start/callback. It is mounted on the app (`/auth`) because the API middleware
 *     refuses every request without a credential.
 *
 * Failures from the identity service carry a status. The route never echoes the
 * underlying reason: "wrong challenge" and "wrong signature" are the same answer to
 * the caller, and different lines in the log.
 */

import { Hono } from "hono";

import type { Context } from "hono";
import { createSealedStore } from "../../auth/sealed";
import type { TokenClaims } from "../../enroute/hooks/token";
import { clientIp, clientUserAgent, recordAudit } from "../../lib/audit";
import { log } from "../../lib/logger";
import { randomUrlSafe } from "../../auth/oidc";
import { IdentityError } from "../../identity/service";
import { identityFor } from "../../identity/registry";
import type { AssertionResponse, RegistrationResponse } from "../../identity/webauthn";
import type { Store, UserRecord } from "../../store/types";
import {
  accessOf,
  apiError,
  forbidden,
  isAdmin,
  type ApiDeps,
  type ApiEnv,
} from "./helpers";

const FAILURES: Record<string, string> = {
  rate_limited: "Too many codes were requested. Try again later.",
  invalid_code: "That code is not valid.",
  expired_code: "That code has expired.",
  too_many_attempts: "That code can no longer be used.",
  passkey_refused: "That passkey could not be verified.",
  challenge: "That attempt expired. Start again.",
  credential_exists: "That passkey is already registered.",
  unknown_account: "Not Found",
  email_required: "An email address is required.",
  email_unverified: "The provider has not verified that email address.",
  link_disabled: "This provider may not link existing accounts.",
  provision_disabled: "No account exists for this identity.",
  unknown_provider: "Not Found",
  provider_disabled: "This provider is disabled.",
  invalid_provider: "The provider settings are not valid.",
  invalid_policy: "The settings are not valid.",
  login_unavailable: "A login could not be allocated.",
  no_subject: "The provider returned no subject.",
};

function messageFor(error: IdentityError): string {
  return FAILURES[error.code] ?? "The request could not be completed.";
}

function failure(c: Context<ApiEnv>, error: IdentityError): Response {
  if (error.status >= 500) {
    log.error("identity request failed", { code: error.code, detail: error.detail });
  } else {
    log.warn("identity request refused", {
      code: error.code,
      ...(error.detail ? { detail: error.detail } : {}),
    });
  }
  const headers: Record<string, string> =
    error.code === "rate_limited" ? { "retry-after": "3600" } : {};
  return c.newResponse(JSON.stringify({ message: messageFor(error) }), error.status as never, {
    "content-type": "application/json; charset=utf-8",
    ...headers,
  });
}

async function jsonBody(c: Context<ApiEnv>): Promise<Record<string, unknown> | undefined> {
  try {
    const value = (await c.req.json()) as unknown;
    return typeof value === "object" && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

function text(value: unknown, max: number): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? value.trim().slice(0, max) : undefined;
}

function cookieValue(header: string | null | undefined, name: string): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key === name) return rest.join("=");
  }
  return undefined;
}

function safeNext(next: string | undefined): string | undefined {
  if (!next || !next.startsWith("/") || next.startsWith("//")) return undefined;
  return next;
}

/**
 * Claims for a sign-in that did not come from an identity provider. There are no
 * claim groups to trust, so the only groups are the ones this deployment manages
 * itself; team grants are resolved from the login by the access evaluator.
 */
async function localGroups(store: Store, login: string): Promise<string[]> {
  const groups: string[] = [];
  for (const group of await store.groups.list()) {
    if (group.membershipSource !== "korrekt") continue;
    if (group.admins?.includes(login)) groups.push(`korrekt:${group.key}:write`);
    else if (group.members?.includes(login)) groups.push(`korrekt:${group.key}:read`);
  }
  return groups;
}

export async function browserClaims(
  deps: ApiDeps,
  login: string,
  sub: string,
  extra: { name?: string; email?: string; groups?: string[] } = {},
): Promise<TokenClaims> {
  const profile: UserRecord | undefined = await deps.store.users.get(login);
  return {
    sub,
    login,
    ...(extra.name ?? profile?.displayName ? { name: extra.name ?? profile?.displayName } : {}),
    ...(extra.email ?? profile?.email ? { email: extra.email ?? profile?.email } : {}),
    groups: extra.groups ?? (await localGroups(deps.store, login)),
    iat: deps.now(),
    exp: deps.now(),
  };
}

/**
 * Issue a session cookie for a ceremony that proved who the person is. The session row
 * is what "signed-in browsers" lists; a failure to write it must not lose the cookie,
 * because the cookie is the session and the row is its shadow.
 */
async function issueSession(
  c: Context<ApiEnv>,
  deps: ApiDeps,
  claims: TokenClaims,
): Promise<string | undefined> {
  if (!deps.session?.enabled) return undefined;
  const identity = identityFor(deps.store);
  const { idleSeconds } = await identity.sessionLifetime();
  const jti = crypto.randomUUID();
  const token = await deps.session.issue({ ...claims, jti }, deps.now(), idleSeconds);
  if (!token) return undefined;

  try {
    await deps.store.sessions.put(
      {
        id: jti,
        version: 1,
        login: claims.login,
        createdAt: deps.now(),
        lastSeenAt: deps.now(),
        ...(c.req.header("user-agent")
          ? { userAgent: (c.req.header("user-agent") as string).slice(0, 200) }
          : {}),
        ...(clientIp({ get: (name) => c.req.header(name) })
          ? { ip: clientIp({ get: (name) => c.req.header(name) }) as string }
          : {}),
      },
      0,
    );
  } catch (error) {
    log.warn("could not record the identity session", { error });
  }
  return deps.session.cookie(token, idleSeconds);
}

export function registerIdentityRoutes(api: Hono<ApiEnv>, deps: ApiDeps): void {
  const identity = () => identityFor(deps.store);

  api.get("/user/passkeys", async (c) => {
    const login = c.get("claims").login;
    if (!login) return apiError(c, 401, "Requires authentication");
    return c.json({ passkeys: await identity().listPasskeys(login) });
  });

  api.post("/user/passkeys/options", async (c) => {
    const claims = c.get("claims");
    if (!claims.login) return apiError(c, 401, "Requires authentication");
    try {
      const profile = await deps.store.users.get(claims.login);
      const result = await identity().beginPasskeyRegistration(
        claims.login,
        profile?.displayName,
      );
      return c.json(result);
    } catch (error) {
      if (error instanceof IdentityError) return failure(c, error);
      throw error;
    }
  });

  api.post("/user/passkeys", async (c) => {
    const claims = c.get("claims");
    if (!claims.login) return apiError(c, 401, "Requires authentication");
    const body = await jsonBody(c);
    const credential = body?.credential as RegistrationResponse | undefined;
    const challengeId = text(body?.challengeId, 80);
    if (!credential || !challengeId) {
      return apiError(c, 422, "challengeId and credential are required.");
    }
    try {
      const view = await identity().finishPasskeyRegistration(claims.login, {
        ...(text(body?.name, 60) ? { name: text(body?.name, 60) as string } : {}),
        challengeId,
        credential,
      });
      return c.json(view, 201);
    } catch (error) {
      if (error instanceof IdentityError) return failure(c, error);
      throw error;
    }
  });

  api.delete("/user/passkeys/:id", async (c) => {
    const claims = c.get("claims");
    if (!claims.login) return apiError(c, 401, "Requires authentication");
    const removed = await identity().removePasskey(claims.login, c.req.param("id"));
    if (!removed) return apiError(c, 404, "Not Found");
    return c.body(null, 204);
  });

  api.get("/admin/identity", async (c) => {
    const access = await accessOf(c);
    if (!isAdmin(access)) return forbidden(c);
    const service = identity();
    return c.json({
      settings: await service.policy(),
      providers: await service.listProviders(),
    });
  });

  api.patch("/admin/identity/settings", async (c) => {
    const access = await accessOf(c);
    if (!isAdmin(access)) return forbidden(c);
    const body = await jsonBody(c);
    if (!body) return apiError(c, 422, "A JSON body is required.");
    try {
      const claims = c.get("claims");
      const policy = await identity().updatePolicy(body, {
        sub: claims.sub,
        login: claims.login,
      });
      return c.json({ settings: policy });
    } catch (error) {
      if (error instanceof IdentityError) return failure(c, error);
      throw error;
    }
  });

  api.get("/admin/identity/providers", async (c) => {
    const access = await accessOf(c);
    if (!isAdmin(access)) return forbidden(c);
    return c.json({ providers: await identity().listProviders() });
  });

  api.post("/admin/identity/providers", async (c) => {
    const access = await accessOf(c);
    if (!isAdmin(access)) return forbidden(c);
    const body = await jsonBody(c);
    if (!body) return apiError(c, 422, "A JSON body is required.");
    try {
      const claims = c.get("claims");
      const view = await identity().saveProvider(
        {
          ...(text(body.id, 60) ? { id: text(body.id, 60) as string } : {}),
          name: text(body.name, 80) ?? "",
          issuer: text(body.issuer, 300) ?? "",
          clientId: text(body.clientId, 300) ?? "",
          ...(body.clientSecret === null || typeof body.clientSecret === "string"
            ? { clientSecret: body.clientSecret as string | null }
            : {}),
          ...(text(body.groupsClaim, 80) ? { groupsClaim: text(body.groupsClaim, 80) } : {}),
          ...(typeof body.groupMapping === "object" && body.groupMapping !== null
            ? { groupMapping: body.groupMapping as Record<string, string> }
            : {}),
          ...(body.unmappedGroups === "keep" || body.unmappedGroups === "drop"
            ? { unmappedGroups: body.unmappedGroups }
            : {}),
          ...(typeof body.autoProvision === "boolean"
            ? { autoProvision: body.autoProvision }
            : {}),
          ...(typeof body.autoLink === "boolean" ? { autoLink: body.autoLink } : {}),
          ...(typeof body.enabled === "boolean" ? { enabled: body.enabled } : {}),
          ...(body.internalUrl === null || typeof body.internalUrl === "string"
            ? { internalUrl: body.internalUrl as string | null }
            : {}),
        },
        { sub: claims.sub, login: claims.login },
      );
      return c.json(view, 201);
    } catch (error) {
      if (error instanceof IdentityError) return failure(c, error);
      throw error;
    }
  });

  api.delete("/admin/identity/providers/:id", async (c) => {
    const access = await accessOf(c);
    if (!isAdmin(access)) return forbidden(c);
    const claims = c.get("claims");
    const removed = await identity().removeProvider(c.req.param("id"), {
      sub: claims.sub,
      login: claims.login,
    });
    if (!removed) return apiError(c, 404, "Not Found");
    return c.body(null, 204);
  });

  api.post("/admin/identity/recovery", async (c) => {
    const access = await accessOf(c);
    if (!isAdmin(access)) return forbidden(c);
    const body = await jsonBody(c);
    const login = text(body?.login, 80);
    if (!login) return apiError(c, 422, "A login is required.");
    try {
      const claims = c.get("claims");
      const minted = await identity().mintRecoveryCode({
        login,
        actor: { sub: claims.sub, login: claims.login },
        ...(text(body?.reason, 200) ? { reason: text(body?.reason, 200) as string } : {}),
      });
      // The plaintext is returned once and never stored in this form.
      return c.json({ login, code: minted.code, expiresAt: minted.expiresAt }, 201);
    } catch (error) {
      if (error instanceof IdentityError) return failure(c, error);
      throw error;
    }
  });
}

export interface IdentityPublicOptions {
  /** Key for the short-lived OIDC state cookie. Defaults to the token secret. */
  stateSecret?: string;
  /** Where a successful sign-in continues when the request carried no `next`. */
  defaultRedirect?: string;
}

/**
 * The signed-out ceremonies. Mount as `app.route("/auth", createIdentityPublicRouter(deps))`.
 */
export function createIdentityPublicRouter(
  deps: ApiDeps,
  options: IdentityPublicOptions = {},
): Hono<ApiEnv> {
  const router = new Hono<ApiEnv>();
  const stateStore = createSealedStore(options.stateSecret ?? deps.tokenSecret);
  const identity = () => identityFor(deps.store);

  router.post("/passkey/options", async (c) => {
    const body = await jsonBody(c);
    const login = text(body?.login, 80);
    try {
      const result = await identity().beginPasskeyAssertion(login);
      return c.json(result);
    } catch (error) {
      if (error instanceof IdentityError) return failure(c, error);
      throw error;
    }
  });

  router.post("/passkey", async (c) => {
    const body = await jsonBody(c);
    const credential = body?.credential as AssertionResponse | undefined;
    const challengeId = text(body?.challengeId, 80);
    if (!credential || !challengeId) {
      return c.json({ message: "challengeId and credential are required." }, 422);
    }
    try {
      const result = await identity().finishPasskeyAssertion({ challengeId, credential });
      const claims = await browserClaims(deps, result.login, `local:${result.login}`);
      const cookie = await issueSession(c, deps, claims);
      if (!cookie) return c.json({ message: "Sessions are not configured." }, 500);
      c.header("Set-Cookie", cookie);
      return c.json({ login: result.login });
    } catch (error) {
      if (error instanceof IdentityError) return failure(c, error);
      throw error;
    }
  });

  router.post("/email/code", async (c) => {
    const body = await jsonBody(c);
    const login = text(body?.login, 80);
    if (!login) return c.json({ message: "A login is required." }, 422);
    const purpose = body?.purpose === "recovery" ? "recovery" : "sign-in";
    try {
      const result = await identity().requestEmailCode({ login, purpose });
      // Same body whether or not an account exists: the address is never confirmed here.
      return c.json(result);
    } catch (error) {
      if (error instanceof IdentityError) return failure(c, error);
      throw error;
    }
  });

  router.post("/email/code/verify", async (c) => {
    const body = await jsonBody(c);
    const login = text(body?.login, 80);
    const code = text(body?.code, 40);
    if (!login || !code) return c.json({ message: "A login and code are required." }, 422);
    const purpose = body?.purpose === "recovery" ? "recovery" : "sign-in";
    try {
      const result = await identity().verifyEmailCode({ login, code, purpose });
      const claims = await browserClaims(deps, result.login, `local:${result.login}`);
      const cookie = await issueSession(c, deps, claims);
      if (!cookie) return c.json({ message: "Sessions are not configured." }, 500);
      // Recorded before the cookie is handed over: a login that cannot be recorded is
      // a login that did not happen (0038), rather than a session nobody can account for.
      await recordAudit(deps.store, {
        at: deps.now(),
        actor: { sub: claims.sub, login: claims.login },
        action: "session.login",
        target: claims.login,
        detail: { method: "email_code" },
      });
      c.header("Set-Cookie", cookie);
      return c.json({ login: result.login });
    } catch (error) {
      if (error instanceof IdentityError) return failure(c, error);
      throw error;
    }
  });

  router.post("/recovery/email", async (c) => {
    const body = await jsonBody(c);
    const login = text(body?.login, 80);
    if (!login) return c.json({ message: "A login is required." }, 422);
    try {
      return c.json(await identity().requestRecoveryEmail(login));
    } catch (error) {
      if (error instanceof IdentityError) return failure(c, error);
      throw error;
    }
  });

  router.post("/recovery/redeem", async (c) => {
    const body = await jsonBody(c);
    const login = text(body?.login, 80);
    const code = text(body?.code, 80);
    if (!login || !code) return c.json({ message: "A login and code are required." }, 422);
    try {
      const result = await identity().redeemRecovery({ login, code });
      const claims = await browserClaims(deps, result.login, `local:${result.login}`);
      const cookie = await issueSession(c, deps, claims);
      if (!cookie) return c.json({ message: "Sessions are not configured." }, 500);
      await recordAudit(deps.store, {
        at: deps.now(),
        actor: { sub: claims.sub, login: claims.login },
        action: "session.login",
        target: claims.login,
        detail: { method: `recovery_${result.method}` },
      });
      c.header("Set-Cookie", cookie);
      return c.json({ login: result.login, method: result.method });
    } catch (error) {
      if (error instanceof IdentityError) return failure(c, error);
      throw error;
    }
  });

  router.get("/oidc/:provider", async (c) => {
    const providerId = c.req.param("provider");
    const provider = await identity().provider(providerId);
    if (!provider || !provider.enabled) return c.json({ message: "Not Found" }, 404);
    if (!stateStore.enabled) {
      return c.json({ message: "Sessions are not configured." }, 500);
    }

    const state = randomUrlSafe(24);
    const nonce = randomUrlSafe(24);
    const verifier = randomUrlSafe(32);
    const next = safeNext(c.req.query("next"));
    try {
      const oidc = identity().oidcFor(provider);
      const url = await oidc.authorizationUrl({ state, nonce, verifier });
      const sealed = await stateStore.seal(
        { state, nonce, verifier, next, provider: provider.id },
        deps.now(),
        600,
      );
      if (!sealed) return c.json({ message: "Sessions are not configured." }, 500);
      c.header(
        "Set-Cookie",
        `korrekt_identity_oidc=${sealed}; Path=/auth/oidc; HttpOnly; SameSite=Lax; Max-Age=600${
          deps.publicUrl.startsWith("https://") ? "; Secure" : ""
        }`,
      );
      return c.redirect(url, 303);
    } catch (error) {
      log.error("identity provider could not start a sign-in", { provider: provider.id, error });
      return c.json({ message: "The identity provider is unavailable." }, 502);
    }
  });

  router.get("/oidc/:provider/callback", async (c) => {
    const providerId = c.req.param("provider");
    const provider = await identity().provider(providerId);
    if (!provider || !provider.enabled) return c.json({ message: "Not Found" }, 404);

    const fail = (message: string, status = 400) => c.json({ message }, status as never);
    const providerError = c.req.query("error");
    if (providerError) {
      return fail(providerError === "access_denied" ? "Sign-in was cancelled." : "The provider refused sign-in.");
    }
    const code = c.req.query("code");
    const presented = c.req.query("state");
    const sealed = cookieValue(c.req.header("cookie"), "korrekt_identity_oidc");
    const stored = sealed ? await stateStore.open(sealed, deps.now()) : undefined;
    if (typeof stored !== "object" || stored === null) return fail("Sign-in expired. Start again.");
    const flow = stored as {
      state?: unknown;
      nonce?: unknown;
      verifier?: unknown;
      next?: unknown;
      provider?: unknown;
    };
    if (
      typeof flow.state !== "string" ||
      typeof flow.nonce !== "string" ||
      typeof flow.verifier !== "string" ||
      flow.provider !== provider.id
    ) {
      return fail("Sign-in expired. Start again.");
    }
    if (!presented || presented !== flow.state) return fail("Sign-in state did not match.");
    if (!code) return fail("The provider returned no code.");

    try {
      const oidc = identity().oidcFor(provider);
      const idToken = await oidc.exchangeCode({ code, verifier: flow.verifier });
      const tokenIdentity = await oidc.verifyIdToken(idToken, flow.nonce);
      if (!tokenIdentity) return fail("The provider returned an invalid token.");
      const resolved = await identity().resolveOidcLogin(provider.id, tokenIdentity);
      const claims = await browserClaims(
        deps,
        resolved.login,
        `oidc:${provider.id}:${tokenIdentity.sub}`,
        {
          ...(tokenIdentity.name ? { name: tokenIdentity.name } : {}),
          ...(tokenIdentity.email ? { email: tokenIdentity.email } : {}),
          groups: resolved.groups,
        },
      );
      const cookie = await issueSession(c, deps, claims);
      if (!cookie) return fail("Sessions are not configured.", 500);
      await recordAudit(deps.store, {
        at: deps.now(),
        actor: { sub: claims.sub, login: claims.login },
        action: "session.login",
        target: claims.login,
        detail: {
          method: "oidc",
          provider: provider.id,
          created: resolved.created,
          linked: resolved.linked,
        },
      });
      c.header("Set-Cookie", cookie);
      c.header(
        "Set-Cookie",
        "korrekt_identity_oidc=; Path=/auth/oidc; HttpOnly; SameSite=Lax; Max-Age=0",
        { append: true },
      );
      const next = safeNext(typeof flow.next === "string" ? flow.next : undefined);
      return c.redirect(next ?? options.defaultRedirect ?? "/", 303);
    } catch (error) {
      if (error instanceof IdentityError) return failure(c, error);
      log.error("identity provider callback failed", { provider: provider.id, error });
      return c.json({ message: "Sign-in could not be completed." }, 502);
    }
  });

  router.notFound((c) => c.json({ message: "Not Found" }, 404));

  return router;
}

