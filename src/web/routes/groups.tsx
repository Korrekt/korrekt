import type { Hono } from "hono";
import type { WebRuntime } from "../runtime/chain";
import { GroupPage, GroupProjectBoardPage, GroupProjectsPage, GroupsPage } from "../pages";
import type { BoardColumn } from "../pages";
import type { OrgJson, RepoJson, TeamJson } from "../runtime/types";

export function registerGroups(web: Hono, rt: WebRuntime): void {
  const {
    apiCall,
    apiJson,
    viewer,
    fail,
    withAvatar,
    accessOf,
    isAdminClaims,
    isGroupAdminClaims,
    groupClaims,
    loadGroup,
  } = rt;
  web.get("/groups", async (c) => {
    const login = await viewer(c);
    const claims = await groupClaims(c);
    const groups = await Promise.all(
      ((await apiJson<OrgJson[]>(c, "/user/orgs")) ?? []).map(withAvatar),
    );
    return c.render(
      <GroupsPage groups={groups} canCreate={isAdminClaims(await accessOf(claims))} />,
      {
        title: "Groups",
        viewer: login ? { login } : null,
      },
    );
  });

  web.post("/groups", async (c) => {
    const login = await viewer(c);
    if (!login) return c.redirect("/login", 303);
    const form = await c.req.parseBody();
    const key = String(form.key ?? "")
      .trim()
      .toLowerCase();
    if (!/^[a-z0-9][a-z0-9._-]{0,62}$/.test(key)) {
      return c.text(
        "A group key must be one path segment: lowercase letters, digits, dots, dashes.\n",
        422,
      );
    }
    const response = await apiCall(c, `/orgs/${key}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: String(form.name ?? ""),
        description: String(form.description ?? ""),
      }),
    });
    if (!response.ok) {
      return c.newResponse("Could not create the group\n", response.status as never);
    }
    return c.redirect(`/groups/${key}`, 303);
  });

  web.get("/groups/:group", async (c) => {
    const login = await viewer(c);
    const claims = await groupClaims(c);
    const group = (c.req.param("group") ?? "").toLowerCase();
    const org = await loadGroup(c, group);
    if (!org) return c.notFound();
    const teams = (await apiJson<TeamJson[]>(c, `/orgs/${group}/teams`)) ?? [];
    const repos = (await apiJson<RepoJson[]>(c, `/users/${group}/repos?per_page=100`)) ?? [];
    const source = await apiJson<{
      membership_source: string;
      members: string[];
      admins: string[];
    }>(c, `/orgs/${group}/membership-source`);
    return c.render(
      <GroupPage
        group={org}
        teams={teams}
        repos={repos}
        canAdmin={isGroupAdminClaims(await accessOf(claims), group)}
        membershipSource={source?.membership_source === "korrekt" ? "korrekt" : "idp"}
        memberCount={source ? new Set([...source.members, ...source.admins]).size : undefined}
      />,
      { title: org.name || group, viewer: login ? { login } : null },
    );
  });

  /** An organisation's boards (0088): a list, a board, and the forms that move a card. */
  web.get("/groups/:group/projects", async (c) => {
    const login = await viewer(c);
    const claims = await groupClaims(c);
    const group = (c.req.param("group") ?? "").toLowerCase();
    if (!(await loadGroup(c, group))) return c.notFound();
    const projects =
      (await apiJson<Array<{ id: number; name: string; body: string; state: string }>>(
        c,
        `/orgs/${group}/projects`,
      )) ?? [];
    return c.render(
      <GroupProjectsPage
        group={{ login: group }}
        projects={projects}
        canAdmin={isGroupAdminClaims(await accessOf(claims), group)}
      />,
      { title: "Projects", viewer: login ? { login } : null },
    );
  });

  web.get("/groups/:group/projects/:project_id", async (c) => {
    const login = await viewer(c);
    const claims = await groupClaims(c);
    const group = (c.req.param("group") ?? "").toLowerCase();
    if (!(await loadGroup(c, group))) return c.notFound();
    const board = await apiJson<{
      project: { id: number; name: string; body: string; state: string };
      columns: BoardColumn[];
    }>(c, `/orgs/${group}/projects/${c.req.param("project_id")}/board`);
    if (!board) return c.notFound();
    return c.render(
      <GroupProjectBoardPage
        group={{ login: group }}
        project={board.project}
        columns={board.columns}
        canAdmin={isGroupAdminClaims(await accessOf(claims), group)}
      />,
      { title: board.project.name, viewer: login ? { login } : null },
    );
  });

  web.post("/groups/:group/projects", async (c) => {
    const claims = await groupClaims(c);
    const group = (c.req.param("group") ?? "").toLowerCase();
    if (!claims) return c.redirect("/login", 303);
    const form = await c.req.parseBody();
    const response = await apiCall(c, `/orgs/${group}/projects`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: form.name, body: form.body }),
    });
    if (!response.ok) {
      const error = (await response.json().catch(() => ({}))) as { message?: string };
      return fail(c, response.status, error.message ?? "That board was not created.", {
        title: "Projects",
        viewer: null,
      });
    }
    const created = (await response.json()) as { id: number };
    return c.redirect(`/groups/${group}/projects/${created.id}`, 303);
  });

  web.post("/groups/:group/projects/:project_id/cards", async (c) => {
    const claims = await groupClaims(c);
    const group = (c.req.param("group") ?? "").toLowerCase();
    if (!claims) return c.redirect("/login", 303);
    const projectId = c.req.param("project_id");
    const form = await c.req.parseBody();
    const response = await apiCall(
      c,
      `/orgs/${group}/projects/columns/${String(form.column_id)}/cards`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ repository: form.repository, number: Number(form.number) }),
      },
    );
    if (!response.ok) {
      const error = (await response.json().catch(() => ({}))) as { message?: string };
      return fail(c, response.status, error.message ?? "That card was not added.", {
        title: "Projects",
        viewer: null,
      });
    }
    return c.redirect(`/groups/${group}/projects/${projectId}`, 303);
  });

  web.post("/groups/:group/projects/:project_id/cards/:card_id", async (c) => {
    const claims = await groupClaims(c);
    const group = (c.req.param("group") ?? "").toLowerCase();
    if (!claims) return c.redirect("/login", 303);
    const projectId = c.req.param("project_id");
    const cardId = c.req.param("card_id");
    const form = await c.req.parseBody();
    const wantRemove = form.remove !== undefined;
    const path = `/orgs/${group}/projects/columns/cards/${cardId}`;
    const response = wantRemove
      ? await apiCall(c, path, { method: "DELETE" })
      : await apiCall(c, path, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ column_id: Number(form.column_id) }),
        });
    if (!response.ok) {
      const error = (await response.json().catch(() => ({}))) as { message?: string };
      return fail(c, response.status, error.message ?? "That card was not moved.", {
        title: "Projects",
        viewer: null,
      });
    }
    return c.redirect(`/groups/${group}/projects/${projectId}`, 303);
  });
}
