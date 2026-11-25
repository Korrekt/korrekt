import type { Hono } from "hono";
import type { WebRuntime } from "../runtime/chain";
import { SettingsProfilePage } from "../pages";

export function registerSettingsProfile(web: Hono, rt: WebRuntime): void {
  const { deps, apiCall, apiJson, viewer } = rt;
  web.get("/settings", (c) => c.redirect("/settings/profile", 303));

  web.get("/settings/profile", async (c) => {
    const login = await viewer(c);
    if (!login) return c.redirect("/login", 303);
    const user = await apiJson<{
      login: string;
      name?: string;
      bio?: string;
      location?: string;
      blog?: string;
      pronouns?: string;
    }>(c, `/users/${login}`);
    const avatar = await deps.deps.store.avatars.get(login);
    return c.render(
      <SettingsProfilePage
        user={user ?? { login }}
        saved={c.req.query("status") === "saved"}
        avatar={avatar ? { version: avatar.hash, updatedAt: avatar.updatedAt } : undefined}
      />,
      { title: "Settings", viewer: { login } },
    );
  });

  web.post("/settings/profile", async (c) => {
    if (!(await viewer(c))) return c.redirect("/login", 303);
    const form = await c.req.parseBody();
    const response = await apiCall(c, "/user", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        displayName: String(form.displayName ?? ""),
        bio: String(form.bio ?? ""),
        pronouns: String(form.pronouns ?? ""),
        location: String(form.location ?? ""),
        website: String(form.website ?? ""),
      }),
    });
    if (!response.ok) {
      return c.newResponse("Could not save the profile\n", response.status as never);
    }
    return c.redirect("/settings/profile?status=saved", 303);
  });
}
