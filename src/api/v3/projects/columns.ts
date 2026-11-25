import type { Hono } from "hono";

import type { ProjectRecord } from "../../../store/types";
import {
  loadRepo,
  numericId,
  putWithAudit,
  sendJson,
  unprocessable,
  type ApiDeps,
  type ApiEnv,
} from "../helpers";
import { columnJson, columnOf, projectOf, readJson } from "./shared";

export function registerProjectColumns(api: Hono<ApiEnv>, deps: ApiDeps): void {
  api.get("/repos/:owner/:repo/projects/:project_id/columns", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;
    const project = await projectOf(deps, loaded.key, c.req.param("project_id"));
    if (!project) return c.json({ message: "Not Found" }, 404);
    return sendJson(
      c,
      project.columns.map((column) => columnJson(deps, loaded.key, project, column.id)),
    );
  });

  api.post("/repos/:owner/:repo/projects/:project_id/columns", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;
    const project = await projectOf(deps, loaded.key, c.req.param("project_id"));
    if (!project) return c.json({ message: "Not Found" }, 404);
    const body = (await readJson(c)) ?? {};
    const name = typeof body.name === "string" ? body.name.trim() : "";
    if (!name) return unprocessable(c, "name is required.");

    const columnId = crypto.randomUUID();
    const updated: ProjectRecord = {
      ...project,
      columns: [...project.columns, { id: columnId, name }],
      version: project.version + 1,
      updatedAt: deps.now(),
    };
    await putWithAudit(c, deps, deps.store.repo(loaded.key).projects, updated, project.version, {
      action: "project.update",
      scope: loaded.key,
      target: `${loaded.key}#project-${numericId(project.id)}`,
      detail: { column_added: name },
    });
    return sendJson(c, columnJson(deps, loaded.key, updated, columnId), 201);
  });

  api.patch("/repos/:owner/:repo/projects/columns/:column_id", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;
    const found = await columnOf(deps, loaded.key, c.req.param("column_id"));
    if (!found) return c.json({ message: "Not Found" }, 404);
    const body = (await readJson(c)) ?? {};
    const name = typeof body.name === "string" ? body.name.trim() : "";
    if (!name) return unprocessable(c, "name is required.");

    const updated: ProjectRecord = {
      ...found.project,
      columns: found.project.columns.map((column) =>
        column.id === found.column.id ? { ...column, name } : column,
      ),
      version: found.project.version + 1,
      updatedAt: deps.now(),
    };
    await putWithAudit(
      c,
      deps,
      deps.store.repo(loaded.key).projects,
      updated,
      found.project.version,
      {
        action: "project.update",
        scope: loaded.key,
        target: `${loaded.key}#project-${numericId(found.project.id)}`,
        detail: { column_renamed: name },
      },
    );
    return sendJson(c, columnJson(deps, loaded.key, updated, found.column.id));
  });

  api.delete("/repos/:owner/:repo/projects/columns/:column_id", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;
    const found = await columnOf(deps, loaded.key, c.req.param("column_id"));
    if (!found) return c.json({ message: "Not Found" }, 404);
    const repo = deps.store.repo(loaded.key);
    for (const card of (await repo.projectCards.list()).filter(
      (candidate) => candidate.columnId === found.column.id,
    )) {
      await repo.projectCards.delete(card.id, card.version);
    }
    const updated: ProjectRecord = {
      ...found.project,
      columns: found.project.columns.filter((column) => column.id !== found.column.id),
      version: found.project.version + 1,
      updatedAt: deps.now(),
    };
    await putWithAudit(c, deps, repo.projects, updated, found.project.version, {
      action: "project.update",
      scope: loaded.key,
      target: `${loaded.key}#project-${numericId(found.project.id)}`,
      detail: { column_removed: found.column.name },
    });
    return c.body(null, 204);
  });
}
