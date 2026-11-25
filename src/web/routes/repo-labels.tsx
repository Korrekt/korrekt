import type { Hono } from "hono";
import type { WebRuntime } from "../runtime/chain";
import { Icon } from "../icons";
import { ConfirmPage, LabelsPage } from "../pages";

export function registerRepoLabels(web: Hono, rt: WebRuntime): void {
  const { apiCall, apiJson, viewer, issueRepo } = rt;
  web.get("/:owner/:repo/labels", async (c) => {
    const login = await viewer(c);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const repo = await issueRepo(c, key);
    if (!repo) return c.notFound();
    const labels =
      (await apiJson<Array<{ name: string; color: string; description: string | null }>>(
        c,
        `/repos/${key}/labels?per_page=100`,
      )) ?? [];
    return c.render(
      <LabelsPage repo={repo} labels={labels} canWrite={repo.permissions?.push === true} />,
      { title: "Labels", viewer: login ? { login } : null },
    );
  });

  web.get("/:owner/:repo/labels/delete", async (c) => {
    const login = await viewer(c);
    if (!login) return c.redirect("/login", 303);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const name = (c.req.query("name") ?? "").trim();
    const repo = await issueRepo(c, key);
    if (!repo) return c.notFound();
    const labels =
      (await apiJson<Array<{ name: string; color: string }>>(
        c,
        `/repos/${key}/labels?per_page=100`,
      )) ?? [];
    const label = labels.find((entry) => entry.name === name);
    if (!label) return c.notFound();
    return c.render(
      <ConfirmPage
        title={`Delete label "${label.name}"`}
        description={`${key} · labels`}
        meta={`#${label.color}`}
        consequence="The label is removed from every issue and pull request that carries it. The words in those issues are unchanged."
        stays={
          <ul>
            <li>
              <Icon name="check" size={18} />
              Every issue and pull request the label was on.
            </li>
            <li>
              <Icon name="check" size={18} />
              The label's description in this page until you confirm.
            </li>
          </ul>
        }
        action={`/${key}/labels/delete`}
        fields={[
          ["name", label.name],
          ["confirm", "1"],
        ]}
        submit={`Delete ${label.name}`}
        cancelHref={`/${key}/labels`}
        cancelLabel="Keep label"
        note="Nothing is deleted until you click."
      />,
      { title: `Delete ${label.name}`, viewer: { login } },
    );
  });

  web.post("/:owner/:repo/labels", async (c) => {
    if (!(await viewer(c))) return c.redirect("/login", 303);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const form = await c.req.parseBody();
    const response = await apiCall(c, `/repos/${key}/labels`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: String(form.name ?? ""),
        color: String(form.color ?? ""),
        description: String(form.description ?? ""),
      }),
    });
    if (!response.ok) {
      return c.newResponse("Could not create the label\n", response.status as never);
    }
    return c.redirect(`/${key}/labels`, 303);
  });

  // Labels are identified by name, which can contain slashes and spaces, so the web
  // routes take the name in the body instead of the path.
  web.post("/:owner/:repo/labels/update", async (c) => {
    if (!(await viewer(c))) return c.redirect("/login", 303);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const form = await c.req.parseBody();
    const original = String(form.original ?? "");
    const response = await apiCall(c, `/repos/${key}/labels/${encodeURIComponent(original)}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        new_name: String(form.name ?? ""),
        color: String(form.color ?? ""),
        description: String(form.description ?? ""),
      }),
    });
    if (!response.ok) {
      return c.newResponse("Could not update the label\n", response.status as never);
    }
    return c.redirect(`/${key}/labels`, 303);
  });

  web.post("/:owner/:repo/labels/delete", async (c) => {
    if (!(await viewer(c))) return c.redirect("/login", 303);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const form = await c.req.parseBody();
    if (String(form.confirm ?? "") !== "1") {
      return c.text("Confirm the deletion first. Nothing was deleted.\n", 422);
    }
    const name = String(form.name ?? "");
    const response = await apiCall(c, `/repos/${key}/labels/${encodeURIComponent(name)}`, {
      method: "DELETE",
    });
    if (!response.ok) {
      return c.newResponse("Could not delete the label\n", response.status as never);
    }
    return c.redirect(`/${key}/labels`, 303);
  });
}
