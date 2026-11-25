import { Hono } from "hono";

import { createSealedStore } from "../../../auth/sealed";
import { randomUrlSafe } from "../../../auth/oidc";
import { recordAudit } from "../../../lib/audit";
import { log } from "../../../lib/logger";
import { IdentityError } from "../../../identity/service";
import { identityFor } from "../../../identity/registry";
import type { AssertionResponse } from "../../../identity/webauthn";
import type { ApiDeps, ApiEnv } from "../helpers";
import {
  browserClaims,
  cookieValue,
  failure,
  issueSession,
  jsonBody,
  safeNext,
  text,
} from "./shared";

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

  router.post("/sign-in-code", async (c) => {
    const body = await jsonBody(c);
    const login = text(body?.login, 80);
    const code = text(body?.code, 80);
    if (!login || !code) return c.json({ message: "A login and code are required." }, 422);
    try {
      const result = await identity().redeemSignInCode({ login, code });
      const claims = await browserClaims(deps, result.login, `local:${result.login}`);
      const cookie = await issueSession(c, deps, claims);
      if (!cookie) return c.json({ message: "Sessions are not configured." }, 500);
      await recordAudit(deps.store, {
        at: deps.now(),
        actor: { sub: claims.sub, login: claims.login },
        action: "session.login",
        target: claims.login,
        detail: { method: `sign_in_code_${result.method}` },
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
      return fail(
        providerError === "access_denied"
          ? "Sign-in was cancelled."
          : "The provider refused sign-in.",
      );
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
