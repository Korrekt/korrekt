import type { Hono } from "hono";
import type { WebRuntime } from "../runtime/chain";
import { BlockedUsersPage } from "../blocks";

export function registerSettingsSocial(web: Hono, rt: WebRuntime): void {
  const { apiCall, apiJson, viewer, sessionClaims } = rt;
  web.post("/users/:login/follow", async (c) => {
    if (!(await viewer(c))) return c.redirect("/login", 303);
    const target = c.req.param("login") ?? "";
    const form = await c.req.parseBody();
    const unfollow = String(form.action ?? "") === "unfollow";
    await apiCall(c, `/user/following/${encodeURIComponent(target)}`, {
      method: unfollow ? "DELETE" : "PUT",
    });
    return c.redirect(`/users/${target}`, 303);
  });

  web.post("/users/:login/block", async (c) => {
    if (!(await viewer(c))) return c.redirect("/login", 303);
    const target = c.req.param("login") ?? "";
    const form = await c.req.parseBody();
    const unblock = String(form.action ?? "") === "unblock";
    await apiCall(c, `/user/blocks/${encodeURIComponent(target)}`, {
      method: unblock ? "DELETE" : "PUT",
    });
    return c.redirect(`/users/${target}`, 303);
  });

  /** Blocking (0087): the signed-in person's own list, which nobody else can read. */
  web.get("/settings/blocks", async (c) => {
    const claims = await sessionClaims(c);
    if (!claims) return c.redirect("/login", 303);
    const summary = await apiJson<{ blocked: string[] }>(c, "/user/blocked_summary");
    const status = c.req.query("status");
    return c.render(
      <BlockedUsersPage
        blocked={summary?.blocked ?? []}
        {...(status === "blocked" ? { flash: "Blocked." } : {})}
        {...(status === "unblocked" ? { flash: "Unblocked." } : {})}
        {...(c.req.query("error") ? { error: c.req.query("error") as string } : {})}
      />,
      { title: "Blocked people", viewer: { login: claims.login } },
    );
  });

  web.post("/settings/blocks", async (c) => {
    if (!(await sessionClaims(c))) return c.redirect("/login", 303);
    const form = await c.req.parseBody();
    const login = String(form.login ?? "")
      .trim()
      .toLowerCase();
    const response = await apiCall(c, `/user/blocks/${encodeURIComponent(login)}`, {
      method: "PUT",
    });
    if (!response.ok) {
      const error = (await response.json().catch(() => ({}))) as { message?: string };
      return c.redirect(
        `/settings/blocks?error=${encodeURIComponent(error.message ?? "That is not a person here.")}`,
        303,
      );
    }
    return c.redirect("/settings/blocks?status=blocked", 303);
  });

  web.post("/settings/blocks/:login/remove", async (c) => {
    if (!(await sessionClaims(c))) return c.redirect("/login", 303);
    await apiCall(c, `/user/blocks/${encodeURIComponent(c.req.param("login"))}`, {
      method: "DELETE",
    });
    return c.redirect("/settings/blocks?status=unblocked", 303);
  });
}
