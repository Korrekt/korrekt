import type { Hono } from "hono";
import type { WebRuntime } from "../runtime/chain";
import { log } from "../../lib/logger";
import { renderMarkdown } from "../../lib/markdown";
import { auditWeb } from "../runtime/audit-web";

export function registerLogout(web: Hono, rt: WebRuntime): void {
  const { deps, sessionClaims } = rt;
  web.post("/logout", async (c) => {
    const claims = await sessionClaims(c);
    if (claims) {
      await auditWeb(c, deps, {
        action: "session.logout",
        claims,
        detail: { method: deps.oidc?.enabled ? "oidc" : "browser" },
      });
    }
    c.header("Set-Cookie", deps.session.clearCookie());

    // Clearing the browser's cookie is not revocation: a copy of it stays a valid session
    // until it expires. Sign-out writes the `jti` into the same list as "sign out
    // everywhere" (D24), so a copied or rotated cookie stops working on the next request.
    if (claims && deps.deps.store) {
      try {
        const store = deps.deps.store;
        const record = await store.sessions.get(claims.jti);
        if (record && record.endedAt === undefined) {
          await store.sessions.put(
            { ...record, endedAt: deps.now(), version: record.version + 1 },
            record.version,
          );
        }
        if (!(await store.revocations.has(claims.jti))) {
          await store.revocations.put(
            {
              id: claims.jti,
              sub: claims.sub,
              exp: claims.exp,
              revokedAt: deps.now(),
              reason: "signed out",
              version: 1,
            },
            0,
          );
        }
      } catch (error) {
        log.warn("could not revoke the session on sign-out", { error });
      }
    }

    // Signing out of Korrekt while the provider still holds a session means the next
    // visit silently signs back in, which nobody expects from "sign out".
    const logout =
      deps.oidc?.enabled === true
        ? await deps.oidc
            .logoutUrl({ postLogoutRedirectUri: `${deps.publicUrl}/` })
            .catch(() => undefined)
        : undefined;
    return c.redirect(logout ?? "/", 303);
  });

  /**
   * The comment editor's preview. It is the same renderer as the stored comment, so the
   * preview cannot promise Markdown the page will later refuse, and it is sanitized on
   * the same path. Previewing writes nothing, so it needs no session.
   */
  web.post("/markdown/preview", async (c) => {
    const body = await c.req.json<{ text?: string }>().catch(() => ({ text: undefined }));
    return c.html(renderMarkdown(typeof body.text === "string" ? body.text : ""));
  });
}
