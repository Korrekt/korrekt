import type { Hono } from "hono";
import type { WebRuntime } from "../runtime/chain";
import { jsxRenderer } from "hono/jsx-renderer";
import { log } from "../../lib/logger";
import { NO_ACCESS, accessFromClaims, isAdmin as isAdminAccess } from "../../policy/access";
import { visibilityOf } from "../../store/types";
import { RESERVED_OWNERS, repoContext, repoTabs, scopeChoices } from "../chrome";
import { CONTENT_SECURITY_POLICY } from "../csp";
import { Layout } from "../layout";
import { THEME_COOKIE, cookieValue } from "../runtime/cookies";
import type { ChromeRepo } from "../chrome";

export function registerMiddleware(web: Hono, rt: WebRuntime): void {
  const {
    deps,
    avatarByRequest,
    unreadByRequest,
    accessByRequest,
    repoByRequest,
    repositoriesByRequest,
    cssDir,
    frameworkFile,
    consoleScriptFile,
    assetVersion,
    apiJson,
    sessionClaims,
    avatarsFor,
    avatarVersionsByRequest,
  } = rt;

  // The policy rides on every document the web tier renders and on nothing else: an asset
  // or an avatar is not a page, and the API and Git are other routes on the app.
  web.use("*", async (c, next) => {
    await next();
    const type = c.res.headers.get("content-type") ?? "";
    if (type.includes("text/html")) {
      c.header("content-security-policy", CONTENT_SECURITY_POLICY);
    }
  });

  web.use(
    "*",
    jsxRenderer(
      (props, c) => {
        const storedTheme = cookieValue(c.req.header("cookie"), THEME_COOKIE);
        // "dark" was this theme's name before the framework gave it one; a saved
        // preference outlives a rename.
        const theme = storedTheme === "dark" ? "dusk" : storedTheme;
        const url = new URL(c.req.url);
        // Cached by the middleware, where awaiting is legal: a route with no store behind
        // it must still render a page, so a failed read simply means no avatar.
        const viewerAvatar = props.viewer ? avatarByRequest.get(c.req.raw) : undefined;
        // Same rule for the unread dot: absent means "no dot", never a failed page.
        const viewerUnread = props.viewer ? unreadByRequest.get(c.req.raw) === true : false;
        const repo = repoByRequest.get(c.req.raw);
        // Read by the middleware below, where awaiting is legal; the renderer only asks.
        const repoAvatar = repo
          ? avatarVersionsByRequest.get(c.req.raw)?.get(repo.full_name)
          : undefined;
        return (
          <Layout
            {...props}
            theme={theme === "light" || theme === "dusk" ? theme : undefined}
            next={`${url.pathname}${url.search}`}
            viewerAvatar={viewerAvatar}
            viewerUnread={viewerUnread}
            // Only an instance administrator is offered the section, so nobody is shown a
            // door that opens onto a 403.
            admin={isAdminAccess(accessByRequest.get(c.req.raw) ?? NO_ACCESS)}
            current={url.pathname}
            context={repo ? repoContext(repo, repoAvatar) : undefined}
            scopes={scopeChoices(
              repositoriesByRequest.get(c.req.raw) ?? [],
              accessByRequest.get(c.req.raw) ?? NO_ACCESS,
              repo?.full_name,
            )}
            tabs={repo ? repoTabs(repo, url.pathname) : undefined}
            cssVersion={assetVersion(cssDir)}
            frameworkVersion={assetVersion(frameworkFile)}
            scriptVersion={assetVersion(consoleScriptFile)}
            build={deps.build?.()}
            liveReload={deps.liveReload}
            docsUrl={deps.docsUrl}
            contactUrl={deps.contactUrl}
          />
        );
      },
      { docType: true },
    ),
  );

  // A page that changes when the code changes must not be cached blind. Assets are
  // versioned by content hash and may be cached forever; everything else revalidates.
  web.use("*", async (c, next) => {
    await next();
    const path = new URL(c.req.url).pathname;
    if (!path.startsWith("/assets/") && !path.startsWith("/avatars/")) {
      c.header("cache-control", "no-cache");
    }
  });

  // Read the session before any route runs, so the shell can answer "who is this, and are
  // they an administrator" without every route passing it down.
  web.use("*", async (c, next) => {
    const claims = await sessionClaims(c);
    // Only a page the shell renders needs these; asset and avatar responses never do.
    const path = new URL(c.req.url).pathname;
    if (!path.startsWith("/assets/") && !path.startsWith("/avatars/")) {
      try {
        accessByRequest.set(c.req.raw, await accessFromClaims(deps.deps.store, claims));
        // The scope picker's choices. Filtered by the same access answer the page uses, so
        // the header never offers a repository the caller cannot open.
        const versions = await avatarsFor(c);
        repositoriesByRequest.set(
          c.req.raw,
          (await deps.deps.store.repositories.list()).map((meta) => {
            const avatar = versions.get(meta.key);
            return {
              key: meta.key,
              visibility: visibilityOf(meta),
              private: visibilityOf(meta) !== "public",
              updatedAt: meta.updatedAt,
              ...(avatar ? { avatar } : {}),
            };
          }),
        );
      } catch {
        // A page must still render when the policy cannot be read; it just shows no door.
      }
      if (claims) {
        const login = claims.login.toLowerCase();
        try {
          const avatar = await deps.deps.store.avatars.get(login);
          if (avatar) avatarByRequest.set(c.req.raw, avatar.hash);
        } catch {
          // The shell showing the generated face is better than a page that will not render.
        }
        try {
          // One read of the projection, not an HTTP round trip: the shell asks this on
          // every page, and a notification list per navigation is a second request per
          // navigation. `some` stops at the first unread thread — the dot needs a fact,
          // not a count.
          const unread = (await deps.deps.store.notifications.list()).some(
            (thread) => thread.login.toLowerCase() === login && thread.unread,
          );
          if (unread) unreadByRequest.set(c.req.raw, true);
        } catch {
          // No dot. A badge is never worth failing the page that carries it.
        }
      }
    }
    await next();
  });

  /**
   * Resolve the repository the page is inside, once, for the shell.
   *
   * The header's second row is the place's own tabs, and the place is only known from the
   * URL. Deciding it here rather than in forty routes means a new repository page cannot
   * forget to draw its navigation in the black strip, and no page can draw a second copy
   * of it on paper.
   */
  web.use("*", async (c, next) => {
    const path = new URL(c.req.url).pathname;
    const match = /^\/([^/]+)\/([^/]+)(?:\/|$)/.exec(path);
    // `/assets/...` and the like own their first segment; only a two-segment path whose
    // first segment is not a product route can be a repository.
    if (match && !RESERVED_OWNERS.has(match[1]!)) {
      try {
        const repo = await apiJson<ChromeRepo>(c, `/repos/${match[1]}/${match[2]}`);
        if (repo) repoByRequest.set(c.req.raw, repo);
      } catch {
        // The header must not be the reason a page fails to render; without an answer it
        // falls back to the section menu.
      }
    }
    await next();
  });

  // SameSite=Lax plus an Origin check: a cross-site form cannot change state.
  web.use("*", async (c, next) => {
    if (["POST", "PUT", "PATCH", "DELETE"].includes(c.req.method)) {
      const origin = c.req.header("origin");
      if (origin) {
        try {
          if (new URL(origin).host !== new URL(deps.publicUrl).host) {
            return c.text("cross-origin request refused\n", 403);
          }
        } catch {
          return c.text("cross-origin request refused\n", 403);
        }
      }
    }
    await next();
  });

  /**
   * A sliding session, still without a refresh token (D3): the cookie is the session, so
   * renewal replaces it rather than pairing it with a second credential.
   *
   * Past half its life the response carries a fresh token with a new `jti`, and the old
   * `jti` is revoked — a copy of the old cookie stops working on the very next request.
   * The token carries the first sign-in time, so renewal never extends the absolute
   * ceiling (`ABSOLUTE_MAX_AGE`); at that point the session ends instead.
   *
   * The rotation happens *after* the route runs: a page proxied to the API still sends the
   * cookie it arrived with, and that cookie must still verify. A route that already set or
   * cleared the session cookie itself (sign-in, sign-out, sign-out-everywhere) owns the
   * outcome and is left alone.
   */
  web.use("*", async (c, next) => {
    const now = deps.now();
    const claims = await deps.session.fromRequest(c.req.raw.headers, now);
    const rotate = claims ? deps.session.shouldRenew(claims, now) : false;

    await next();
    if (!claims || !rotate) return;

    const store = deps.deps.store;
    if (!store) return;

    const cookies = c.res.headers.getSetCookie?.() ?? [];
    if (cookies.some((cookie) => cookie.startsWith("korrekt_session="))) return;

    const renewed = await deps.session.renew(claims, now);
    if (!renewed) return;

    try {
      const previous = await store.sessions.get(claims.jti);
      if (previous) {
        await store.sessions.put(
          { ...previous, endedAt: now, version: previous.version + 1 },
          previous.version,
        );
      }
      await store.sessions.put(
        {
          id: renewed.claims.jti,
          version: 1,
          login: claims.login,
          createdAt: renewed.claims.signedInAt,
          lastSeenAt: now,
          ...(previous?.userAgent ? { userAgent: previous.userAgent } : {}),
          ...(previous?.ip ? { ip: previous.ip } : {}),
        },
        0,
      );
      if (!(await store.revocations.has(claims.jti))) {
        await store.revocations.put(
          {
            id: claims.jti,
            sub: claims.sub,
            // The old token cannot verify past its own expiry, so the record need not
            // outlive it.
            exp: claims.exp,
            revokedAt: now,
            reason: "session renewed",
            version: 1,
          },
          0,
        );
      }
    } catch (error) {
      // Without the record the new `jti` is invisible to sign-out-everywhere, so the old
      // cookie stays in place rather than handing out a session that cannot be revoked.
      log.warn("could not rotate the session", { error });
      return;
    }

    c.header("Set-Cookie", deps.session.cookie(renewed.token, renewed.claims.exp - now), {
      append: true,
    });
  });
}
