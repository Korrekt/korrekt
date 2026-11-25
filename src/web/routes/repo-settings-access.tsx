import type { Hono } from "hono";
import type { WebRuntime } from "../runtime/chain";
import { Icon } from "../icons";
import { ConfirmPage } from "../pages";
import type { RepoJson } from "../runtime/types";

export function registerRepoSettingsAccess(web: Hono, rt: WebRuntime): void {
  const { apiAnswer, apiJson, viewer, fail, mirrorAction, accessSettingsPage } = rt;
  web.get("/:owner/:repo/settings", (c) =>
    c.redirect(`/${c.req.param("owner")}/${c.req.param("repo")}/settings/general`, 303),
  );

  web.get("/:owner/:repo/settings/mirror/delete", async (c) => {
    const login = await viewer(c);
    if (!login) return c.redirect("/login", 303);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const repo = await apiJson<RepoJson>(c, `/repos/${key}`);
    if (!repo) return c.notFound();
    return c.render(
      <ConfirmPage
        title="Stop mirroring"
        description={`${key} · mirror`}
        consequence="The mirror stops fetching from its upstream. The repository and everything already fetched stay where they are."
        stays={
          <ul>
            <li>
              <Icon name="check" size={18} />
              Every commit and ref already mirrored.
            </li>
            <li>
              <Icon name="check" size={18} />
              The repository's own branches and settings.
            </li>
          </ul>
        }
        action={`/${key}/settings/mirror/delete`}
        fields={[["confirm", "1"]]}
        submit="Stop mirroring"
        cancelHref={`/${key}/settings/general`}
        cancelLabel="Keep mirroring"
        note="Nothing changes until you click."
      />,
      { title: "Stop mirroring", viewer: { login } },
    );
  });

  /**
   * Adding and removing a collaborator. HTML has no PUT or DELETE, so these two forms are
   * those methods against the API; the page it returns to is the same card.
   */
  web.post("/:owner/:repo/settings/access", async (c) => {
    const login = await viewer(c);
    if (!login) return c.redirect("/login", 303);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const repo = await apiJson<RepoJson>(c, `/repos/${key}`);
    if (!repo) return c.notFound();
    if (repo.permissions?.admin !== true) {
      return fail(
        c,
        403,
        "Repository settings are for the people who administer this repository.",
        {
          title: "Settings",
          viewer: { login },
        },
      );
    }
    const form = await c.req.parseBody();
    const target = String(form.login ?? "").trim();
    const role = String(form.role ?? "write");
    const answer = await apiAnswer(c, `/repos/${key}/collaborators/${encodeURIComponent(target)}`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ permission: role }),
    });
    if (!answer.ok) {
      return accessSettingsPage(c, key, repo, login, {
        error: answer.message ?? "That collaborator could not be added.",
      });
    }
    return c.redirect(`/${key}/settings/access?status=added`, 303);
  });

  web.post("/:owner/:repo/settings/access/remove", async (c) => {
    const login = await viewer(c);
    if (!login) return c.redirect("/login", 303);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const repo = await apiJson<RepoJson>(c, `/repos/${key}`);
    if (!repo) return c.notFound();
    if (repo.permissions?.admin !== true) {
      return fail(
        c,
        403,
        "Repository settings are for the people who administer this repository.",
        {
          title: "Settings",
          viewer: { login },
        },
      );
    }
    const form = await c.req.parseBody();
    const target = String(form.login ?? "").trim();
    const answer = await apiAnswer(c, `/repos/${key}/collaborators/${encodeURIComponent(target)}`, {
      method: "DELETE",
    });
    if (!answer.ok) {
      return accessSettingsPage(c, key, repo, login, {
        error: answer.message ?? "That collaborator could not be removed.",
      });
    }
    return c.redirect(`/${key}/settings/access?status=removed`, 303);
  });

  web.post("/:owner/:repo/settings/mirror", mirrorAction("PUT", ""));
  web.post("/:owner/:repo/settings/mirror/delete", mirrorAction("DELETE", ""));
  web.post("/:owner/:repo/settings/mirror/fetch", mirrorAction("POST", "/fetch"));
}
