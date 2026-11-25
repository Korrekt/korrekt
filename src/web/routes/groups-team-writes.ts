import type { Hono } from "hono";
import type { WebRuntime } from "../runtime/chain";

export function registerGroupsTeamWrites(web: Hono, rt: WebRuntime): void {
  const { apiCall, viewer } = rt;
  web.post("/groups/:group/teams/:team/repositories", async (c) => {
    if (!(await viewer(c))) return c.redirect("/login", 303);
    const group = (c.req.param("group") ?? "").toLowerCase();
    const slug = c.req.param("team") ?? "";
    const form = await c.req.parseBody();
    const repo = String(form.repo ?? "").trim();
    const adding = String(form.action ?? "") === "add";
    if (!adding && String(form.confirm ?? "") !== "1") {
      return c.text("Confirm the removal first. Nothing was changed.\n", 422);
    }
    const permission = String(form.permission ?? "read");

    const response = await apiCall(c, `/orgs/${group}/teams/${slug}/repos/${repo}`, {
      method: adding ? "PUT" : "DELETE",
      ...(adding
        ? {
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ permission }),
          }
        : {}),
    });
    if (!response.ok) {
      const body = (await response.json().catch(() => ({}))) as { message?: string };
      return c.text(
        `${body.message ?? "Could not change team access."}\n`,
        response.status as never,
      );
    }
    return c.redirect(`/groups/${group}/teams/${slug}`, 303);
  });

  web.post("/groups/:group/teams/:team/members", async (c) => {
    if (!(await viewer(c))) return c.redirect("/login", 303);
    const group = (c.req.param("group") ?? "").toLowerCase();
    const slug = c.req.param("team") ?? "";
    const form = await c.req.parseBody();
    const handle = String(form.login ?? "").trim();
    const adding = String(form.action ?? "") === "add";
    if (!adding && String(form.confirm ?? "") !== "1") {
      return c.text("Confirm the removal first. Nothing was changed.\n", 422);
    }
    const role = form.maintainer === "1" ? "?role=maintainer" : "";
    const response = await apiCall(
      c,
      `/orgs/${group}/teams/${slug}/memberships/${encodeURIComponent(handle)}${adding ? role : ""}`,
      { method: adding ? "PUT" : "DELETE" },
    );
    if (!response.ok) {
      return c.newResponse("Could not change the team\n", response.status as never);
    }
    return c.redirect(`/groups/${group}/teams/${slug}`, 303);
  });

  web.post("/groups/:group/teams/:team/settings", async (c) => {
    if (!(await viewer(c))) return c.redirect("/login", 303);
    const group = (c.req.param("group") ?? "").toLowerCase();
    const slug = c.req.param("team") ?? "";
    const form = await c.req.parseBody();
    const response = await apiCall(c, `/orgs/${group}/teams/${slug}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: String(form.name ?? ""),
        description: String(form.description ?? ""),
      }),
    });
    if (!response.ok) {
      return c.newResponse("Could not save the team\n", response.status as never);
    }
    return c.redirect(`/groups/${group}/teams/${slug}`, 303);
  });
}
