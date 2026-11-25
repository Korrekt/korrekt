import type { Hono } from "hono";
import type { WebRuntime } from "../runtime/chain";
import { randomUrlSafe } from "../../auth/oidc";
import { LoginPage } from "../pages";
import { auditWeb } from "../runtime/audit-web";
import { OIDC_STATE_COOKIE, cookieValue } from "../runtime/cookies";

export function registerLogin(web: Hono, rt: WebRuntime): void {
  const {
    deps,
    oidcState,
    stateCookie,
    safeNext,
    startSession,
    notePerson,
    refillAvatarFromProvider,
  } = rt;
  web.get("/login", async (c) => {
    const next = safeNext(c.req.query("next"));

    // The provider round trip starts only when the page asks for it. Rendering the page
    // by default is what keeps a passkey and a one-time code reachable on a deployment
    // that also offers SSO — a redirect here would hide both behind a provider nobody
    // has to use.
    if (deps.oidc?.enabled && c.req.query("sso") === "1") {
      if (!deps.session.enabled || !oidcState.enabled) {
        return c.text("KORREKT_SESSION_SECRET is not configured\n", 500);
      }

      const state = randomUrlSafe(24);
      const nonce = randomUrlSafe(24);
      const verifier = randomUrlSafe(32);
      const sealed = await oidcState.seal({ state, nonce, verifier, next }, deps.now(), 600);
      if (!sealed) return c.text("sign-in could not start\n", 500);

      let url: string;
      try {
        url = await deps.oidc.authorizationUrl({ state, nonce, verifier });
      } catch {
        return c.render(<LoginPage oidc error="The identity provider is unavailable." />, {
          title: "Sign in",
          viewer: null,
          bare: true,
        });
      }

      c.header("Set-Cookie", stateCookie(sealed, 600));
      return c.redirect(url, 302);
    }

    return c.render(<LoginPage oidc={Boolean(deps.oidc?.enabled)} next={next} passkey />, {
      title: "Sign in",
      viewer: null,
      bare: true,
    });
  });

  web.get("/login/callback", async (c) => {
    if (!deps.oidc?.enabled) return c.notFound();

    const fail = (message: string, status = 400) => {
      c.status(status as 400);
      c.header("Set-Cookie", stateCookie("", 0));
      return c.render(<LoginPage oidc error={message} />, {
        title: "Sign in",
        viewer: null,
        bare: true,
      });
    };

    // `access_denied` is what an identity provider sends when the person pressed Cancel
    // on its own consent screen; saying "refused" would blame them for a decision they
    // made, and "cancelled" is what actually happened.
    const providerError = c.req.query("error");
    if (providerError === "access_denied") return fail("Sign-in was cancelled.");
    if (providerError) return fail("The identity provider refused sign-in.");

    const presented = c.req.query("state");
    const code = c.req.query("code");
    const stored = await oidcState.open(
      cookieValue(c.req.header("cookie"), OIDC_STATE_COOKIE) ?? "",
      deps.now(),
    );
    if (
      typeof stored !== "object" ||
      stored === null ||
      typeof (stored as { state?: unknown }).state !== "string" ||
      typeof (stored as { nonce?: unknown }).nonce !== "string" ||
      typeof (stored as { verifier?: unknown }).verifier !== "string"
    ) {
      return fail("Sign-in expired. Start again.");
    }
    const flow = stored as {
      state: string;
      nonce: string;
      verifier: string;
      next?: string;
    };
    if (!presented || presented !== flow.state) return fail("Sign-in state did not match.");
    if (!code) return fail("The identity provider returned no code.");

    let identity;
    try {
      const idToken = await deps.oidc.exchangeCode({ code, verifier: flow.verifier });
      identity = await deps.oidc.verifyIdToken(idToken, flow.nonce);
    } catch {
      return fail("Sign-in could not be completed.", 502);
    }
    if (!identity) return fail("The identity provider returned an invalid token.");
    // Email is a notification channel, so an address the provider says is unverified is
    // refused here rather than used later: mailing an address nobody proved they own is
    // how a forge becomes a spam relay.
    if (identity.email && identity.emailVerified === false) {
      return fail("The identity provider says your email address is unverified.", 403);
    }

    const token = await startSession(c, {
      sub: identity.sub,
      login: identity.login,
      ...(identity.name ? { name: identity.name } : {}),
      ...(identity.email ? { email: identity.email } : {}),
      groups: identity.groups,
    });
    if (!token) return fail("KORREKT_SESSION_SECRET is not configured.", 500);

    await notePerson(identity.login, identity.name, identity.email);
    await refillAvatarFromProvider(identity.login, identity.picture);
    // The record comes first: with audit fail-closed (0038), a failure here must leave
    // the browser without a session rather than hand out one nothing accounts for.
    await auditWeb(c, deps, {
      action: "session.login",
      claims: { sub: identity.sub, login: identity.login },
      detail: { method: "oidc", groups: identity.groups.length },
    });
    c.header("Set-Cookie", deps.session.cookie(token));
    c.header("Set-Cookie", stateCookie("", 0), { append: true });
    return c.redirect(safeNext(flow.next) ?? "/", 303);
  });
}
