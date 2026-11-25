import type { Hono } from "hono";
import type { WebRuntime } from "../runtime/chain";
import { log } from "../../lib/logger";
import { Icon } from "../icons";
import { ConfirmPage, SessionsPage } from "../pages";
import { auditWeb } from "../runtime/audit-web";

export function registerSettingsSessions(web: Hono, rt: WebRuntime): void {
  const { deps, sessionClaims } = rt;
  web.get("/settings/sessions", async (c) => {
    const claims = await sessionClaims(c);
    if (!claims) return c.redirect("/login", 303);

    const revoked = new Set((await deps.deps.store.revocations.list()).map((record) => record.id));
    const active = (await deps.deps.store.sessions.list())
      .filter(
        (record) =>
          record.login === claims.login && record.endedAt === undefined && !revoked.has(record.id),
      )
      .sort((left, right) => right.lastSeenAt - left.lastSeenAt);

    return c.render(
      <SessionsPage
        sessions={active.map((record) => ({
          id: record.id,
          createdAt: record.createdAt,
          lastSeenAt: record.lastSeenAt,
          userAgent: record.userAgent,
          ip: record.ip,
          current: record.id === claims.jti,
        }))}
      />,
      { title: "Sessions", viewer: { login: claims.login } },
    );
  });

  /**
   * Signing out everywhere writes every session `jti` into the same revocation list access
   * tokens use (D24), then clears this browser's cookie. Nothing else has to change: the
   * session verifier already refuses a revoked `jti`.
   */
  web.get("/settings/sessions/revoke", async (c) => {
    const claims = await sessionClaims(c);
    if (!claims) return c.redirect("/login", 303);
    return c.render(
      <ConfirmPage
        title="Sign out everywhere"
        description="Settings · sessions"
        consequence="Every session for this account, including this one, is revoked. You will have to sign in again on every device."
        stays={
          <ul>
            <li>
              <Icon name="check" size={18} />
              Your access tokens; they are separate and still work.
            </li>
            <li>
              <Icon name="check" size={18} />
              Your account, profile and repositories.
            </li>
          </ul>
        }
        action="/settings/sessions/revoke"
        fields={[["confirm", "1"]]}
        submit="Sign out everywhere"
        cancelHref="/settings/sessions"
        cancelLabel="Keep sessions"
        note="Nothing changes until you click."
      />,
      { title: "Sign out everywhere", viewer: { login: claims.login } },
    );
  });

  web.post("/settings/sessions/revoke", async (c) => {
    const claims = await sessionClaims(c);
    if (!claims) return c.redirect("/login", 303);
    const form = await c.req.parseBody();
    if (String(form.confirm ?? "") !== "1") {
      return c.text("Confirm that every session should end. Nothing was changed.\n", 422);
    }

    for (const record of await deps.deps.store.sessions.list()) {
      if (record.login !== claims.login || record.endedAt !== undefined) continue;
      try {
        if (!(await deps.deps.store.revocations.has(record.id))) {
          await deps.deps.store.revocations.put(
            {
              id: record.id,
              sub: claims.sub,
              exp: deps.now() + 60 * 60 * 24 * 30,
              revokedAt: deps.now(),
              reason: "signed out everywhere",
              version: 1,
            },
            0,
          );
        }
        await deps.deps.store.sessions.put(
          { ...record, endedAt: deps.now(), version: record.version + 1 },
          record.version,
        );
      } catch (error) {
        log.warn("could not end a session", { error });
      }
    }

    await auditWeb(c, deps, {
      action: "session.revoke",
      claims,
      target: claims.login,
    });
    c.header("Set-Cookie", deps.session.clearCookie());
    return c.redirect("/login", 303);
  });
}
