import type { Hono } from "hono";
import { repositoryWatermark } from "../live";
import type { WebRuntime } from "../runtime/chain";
import { MergeQueuePage, ProjectBoardPage, ProjectsPage } from "../pages";
import type { RepoJson } from "../runtime/types";

export function registerRepoProjects(web: Hono, rt: WebRuntime): void {
  const { apiCall, apiJson, viewer, fail, backTo } = rt;
  web.get("/:owner/:repo/merge-queue", async (c) => {
    const login = await viewer(c);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const repo = await apiJson<RepoJson>(c, `/repos/${key}`);
    if (!repo) return c.notFound();
    const entries =
      (await apiJson<
        Array<{
          pull_number: number;
          state: string;
          head_sha: string;
          enqueued_at: string;
          error?: string | null;
          merge_commit_sha?: string | null;
        }>
      >(c, `/repos/${key}/merge-queue`)) ?? [];
    return c.render(<MergeQueuePage repo={repo} entries={entries} />, {
      title: "Merge queue",
      viewer: login ? { login } : null,
    });
  });

  web.get("/:owner/:repo/projects", async (c) => {
    const login = await viewer(c);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const repo = await apiJson<RepoJson>(c, `/repos/${key}`);
    if (!repo) return c.notFound();
    const projects =
      (await apiJson<Array<{ id: number; name: string; body: string; state: string }>>(
        c,
        `/repos/${key}/projects`,
      )) ?? [];
    return c.render(
      <ProjectsPage repo={repo} projects={projects} canWrite={repo.permissions?.push === true} />,
      { title: "Projects", viewer: login ? { login } : null },
    );
  });

  web.get("/:owner/:repo/projects/:project_id", async (c) => {
    const login = await viewer(c);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const repo = await apiJson<RepoJson>(c, `/repos/${key}`);
    if (!repo) return c.notFound();
    const board = await apiJson<{
      project: { id: number; name: string; body: string; state: string };
      columns: Array<{
        id: number;
        name: string;
        cards: Array<{ id: number; number: number; title: string; content_type: string }>;
      }>;
    }>(c, `/repos/${key}/projects/${c.req.param("project_id")}/board`);
    if (!board) return c.notFound();
    const watermark = await repositoryWatermark(rt, key);
    return c.render(
      <ProjectBoardPage
        repo={repo}
        project={board.project}
        columns={board.columns}
        canWrite={repo.permissions?.push === true}
        {...(watermark ? { live: { href: `/${key}/live`, at: watermark } } : {})}
      />,
      { title: board.project.name, viewer: login ? { login } : null },
    );
  });

  web.post("/:owner/:repo/projects", async (c) => {
    if (!(await viewer(c))) return c.redirect("/login", 303);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const form = await c.req.parseBody();
    const response = await apiCall(c, `/repos/${key}/projects`, {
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
    return c.redirect(`/${key}/projects/${created.id}`, 303);
  });

  web.post("/:owner/:repo/projects/:project_id/cards", async (c) => {
    if (!(await viewer(c))) return c.redirect("/login", 303);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const projectId = c.req.param("project_id");
    const form = await c.req.parseBody();
    const response = await apiCall(c, `/repos/${key}/projects/columns/${form.column_id}/cards`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ number: Number(form.number) }),
    });
    if (!response.ok) {
      const error = (await response.json().catch(() => ({}))) as { message?: string };
      return fail(c, response.status, error.message ?? "That card was not added.", {
        title: "Projects",
        viewer: null,
      });
    }
    return c.redirect(`/${key}/projects/${projectId}`, 303);
  });

  web.post("/:owner/:repo/projects/:project_id/cards/:card_id", async (c) => {
    if (!(await viewer(c))) return c.redirect("/login", 303);
    const key = `${c.req.param("owner")}/${c.req.param("repo")}`;
    const projectId = c.req.param("project_id");
    const cardId = c.req.param("card_id");
    const form = await c.req.parseBody();
    const wantRemove = form.remove !== undefined;
    const response = wantRemove
      ? await apiCall(c, `/repos/${key}/projects/columns/cards/${cardId}`, { method: "DELETE" })
      : await apiCall(c, `/repos/${key}/projects/columns/cards/${cardId}`, {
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
    return c.redirect(backTo(c, `/${key}/projects/${projectId}`, form.return_to ?? form.next), 303);
  });
}
