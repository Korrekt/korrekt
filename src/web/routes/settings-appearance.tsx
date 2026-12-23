import type { Hono } from "hono";

import { HOME_DESTINATIONS } from "../../store/types";
import type { WebRuntime } from "../runtime/chain";
import { AppearancePage } from "../pages";
import { auditWeb } from "../runtime/audit-web";
import { THEME_COOKIE, cookieValue } from "../runtime/cookies";
import { returnPath } from "../../lib/return-to";

export function registerSettingsAppearance(web: Hono, rt: WebRuntime): void {
  const { deps, viewer, storeAvatar, accessOf, isGroupAdminClaims, groupClaims } = rt;
  /** A group's avatar is stored under the group key, which is what `/avatars/:key` reads. */
  web.post("/groups/:group/avatar", async (c) => {
    const login = await viewer(c);
    if (!login) return c.redirect("/login", 303);
    const group = (c.req.param("group") ?? "").toLowerCase();
    if (!isGroupAdminClaims(await accessOf(await groupClaims(c)), group)) {
      return c.text("Only a group admin can change the group's avatar.\n", 403);
    }

    const form = await c.req.parseBody();
    const stored = await storeAvatar(group, form.avatar);
    if (!stored.ok) return c.text(`${stored.message}\n`, 422);

    await auditWeb(c, deps, {
      action: "group.update",
      claims: { sub: login, login },
      scope: group,
      target: group,
      detail: { avatar: stored.contentType, bytes: stored.bytes },
    });
    return c.redirect(`/groups/${group}/settings?status=saved`, 303);
  });

  web.get("/settings/appearance", async (c) => {
    const login = await viewer(c);
    if (!login) return c.redirect("/login", 303);
    const stored = cookieValue(c.req.header("cookie"), THEME_COOKIE);
    // "dark" was the old name for the same theme; a stored preference must keep working.
    const theme =
      stored === "light" || stored === "dusk" || stored === "dark"
        ? stored === "dark"
          ? "dusk"
          : stored
        : "system";
    const account = await deps.deps.store.users.get(login);
    return c.render(
      <AppearancePage
        theme={theme}
        saved={c.req.query("status") === "saved"}
        destination={account?.homeDestination ?? "home"}
      />,
      { title: "Appearance", viewer: { login } },
    );
  });

  /**
   * Where `/` lands (0106). Stored on the account rather than in a cookie, because it is a
   * preference about a person's work, not about the browser they happen to be using — the
   * same reason the theme is a cookie and this is not.
   */
  web.post("/settings/home-destination", async (c) => {
    const login = await viewer(c);
    if (!login) return c.redirect("/login", 303);
    const form = await c.req.parseBody();
    const requested = String(form.destination ?? "");
    if (!HOME_DESTINATIONS.includes(requested as never))
      return c.text("That is not a place.\n", 422);

    const account = await deps.deps.store.users.get(login);
    if (account) {
      await deps.deps.store.users.put(
        { ...account, homeDestination: requested as (typeof HOME_DESTINATIONS)[number] },
        account.version,
      );
      await auditWeb(c, deps, {
        action: "profile.home",
        claims: { sub: login, login },
        scope: login,
        target: login,
        detail: { homeDestination: requested },
      });
    }
    return c.redirect("/settings/appearance?status=saved", 303);
  });

  web.post("/settings/appearance", async (c) => {
    if (!(await viewer(c))) return c.redirect("/login", 303);
    const form = await c.req.parseBody();
    const requested = String(form.theme ?? "");
    const value =
      requested === "light" || requested === "dusk" || requested === "dark"
        ? requested === "dark"
          ? "dusk"
          : requested
        : "";
    // "system" clears the cookie so the media query takes over again.
    c.header(
      "set-cookie",
      `${THEME_COOKIE}=${value}; Path=/; SameSite=Lax; Max-Age=${value ? 31_536_000 : 0}`,
    );
    return c.redirect("/settings/appearance?status=saved", 303);
  });

  /**
   * The header toggle. Kept separate from the settings form because it is available
   * signed out: a display preference should not need an account.
   */
  web.post("/settings/theme", async (c) => {
    const form = await c.req.parseBody();
    const requested = String(form.theme ?? "");
    const value =
      requested === "light" || requested === "dusk" || requested === "dark"
        ? requested === "dark"
          ? "dusk"
          : requested
        : "";
    c.header(
      "set-cookie",
      `${THEME_COOKIE}=${value}; Path=/; SameSite=Lax; Max-Age=${value ? 31_536_000 : 0}`,
    );
    return c.redirect(returnPath(String(form.next ?? "")) ?? "/", 303);
  });
}
