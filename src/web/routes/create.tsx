import type { Hono } from "hono";
import type { WebRuntime } from "../runtime/chain";
import { isVisibility } from "../../store/types";
import { OWNER } from "../../api/v3/repos/create";
import { returnPath } from "../../lib/return-to";
import { NewGroupPage, NewRepoPage, PickIssueRepoPage } from "../pages";
import type { RepoJson } from "../runtime/types";

export function registerCreate(web: Hono, rt: WebRuntime): void {
  const { deps, apiCall, apiJson, viewer, fail, accessOf, isAdminClaims, groupClaims } = rt;
  web.get("/new/issue", async (c) => {
    const login = await viewer(c);
    if (!login) return c.redirect("/login", 303);
    // One listing, two answers: what can be written to, and how many were left out
    // because an archived repository is read-only. `/user/repos` answers from the
    // registry, which can list a key this store has no record of; opening an issue
    // there would 404, so the picker only offers repositories the store holds.
    const known = new Set((await deps.deps.store.repositories.list()).map((meta) => meta.key));
    const writable =
      (await apiJson<RepoJson[]>(c, "/user/repos?per_page=100"))?.filter(
        (repo) => repo.permissions?.push && known.has(repo.full_name),
      ) ?? [];
    const repos = writable.filter((repo) => !repo.archived);
    const archived = writable.length - repos.length;
    return c.render(
      <PickIssueRepoPage
        repos={repos.map((repo) => ({
          full_name: repo.full_name,
          visibility: repo.visibility,
          private: repo.private,
        }))}
        archived={archived}
      />,
      { title: "New issue", viewer: { login } },
    );
  });

  web.get("/groups/new", async (c) => {
    const login = await viewer(c);
    const canCreate = isAdminClaims(await accessOf(await groupClaims(c)));
    if (!login && !canCreate) return c.redirect("/login", 303);
    return c.render(<NewGroupPage canCreate={canCreate} login={login} />, {
      title: "New group",
      viewer: login ? { login } : null,
    });
  });

  web.get("/new", async (c) => {
    const login = await viewer(c);
    if (!login) return c.redirect("/login", 303);
    return c.render(<NewRepoPage viewer={login} />, {
      title: "New repository",
      viewer: { login },
    });
  });

  web.post("/new", async (c) => {
    const login = await viewer(c);
    if (!login) return c.redirect("/login", 303);

    const form = await c.req.parseBody();
    const owner = String(form.owner ?? login).trim() || login;
    const name = String(form.name ?? "").trim();
    if (!OWNER.test(owner)) return c.text("That owner is not a valid name\n", 422);
    if (!name) return c.text("A name is required\n", 422);

    const path = owner === login ? "/user/repos" : `/orgs/${encodeURIComponent(owner)}/repos`;
    const response = await apiCall(c, path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name,
        description: String(form.description ?? ""),
        visibility: isVisibility(form.visibility) ? form.visibility : "organisation",
        auto_init: form.auto_init === "1",
      }),
    });

    if (!response.ok) {
      const error = (await response.json().catch(() => ({}))) as { message?: string };
      return fail(c, response.status, error.message ?? "Could not create the repository.", {
        title: "New repository",
        viewer: { login },
      });
    }

    const repoPath = `/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`;
    return c.redirect(returnPath(repoPath) ?? "/", 303);
  });
}
