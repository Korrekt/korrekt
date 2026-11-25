import type { Hono } from "hono";

import type { ProjectRecord } from "../../../store/types";
import {
  apiError,
  numericId,
  putWithAudit,
  sendJson,
  unprocessable,
  type ApiDeps,
  type ApiEnv,
} from "../helpers";
import { columnJson } from "../projects";
import { columnOf, loadOrg, projectOf, readJson } from "./shared";

export function registerGroupProjectColumns(api: Hono<ApiEnv>, deps: ApiDeps): void {
  api.get("/orgs/:org/projects/:project_id/columns", async (c) => {
    const loaded = await loadOrg(c, "read");
    if (loaded instanceof Response) return loaded;
    const project = await projectOf(deps, loaded.group, c.req.param("project_id"));
    if (!project) return apiError(c, 404, "Not Found");
    return sendJson(
      c,
      project.columns.map((column) => columnJson(deps, `orgs/${loaded.group}`, project, column.id)),
    );
  });

  api.post("/orgs/:org/projects/:project_id/columns", async (c) => {
    const loaded = await loadOrg(c, "write");
    if (loaded instanceof Response) return loaded;
    const project = await projectOf(deps, loaded.group, c.req.param("project_id"));
    if (!project) return apiError(c, 404, "Not Found");
    const body = (await readJson(c)) ?? {};
    const name = typeof body.name === "string" ? body.name.trim() : "";
    if (!name) return unprocessable(c, "name is required.");
    if (project.columns.length >= 20) return unprocessable(c, "A board holds 20 columns.");

    const updated: ProjectRecord = {
      ...project,
      columns: [...project.columns, { id: crypto.randomUUID(), name }],
      version: project.version + 1,
      updatedAt: deps.now(),
    };
    await putWithAudit(c, deps, deps.store.groupProjects, updated, project.version, {
      action: "project.update",
      scope: loaded.group,
      target: `${loaded.group}#project-${numericId(project.id)}`,
      detail: { column: name },
    });
    const column = updated.columns[updated.columns.length - 1];
    return sendJson(c, columnJson(deps, `orgs/${loaded.group}`, updated, column?.id ?? ""), 201);
  });

  api.patch("/orgs/:org/projects/columns/:column_id", async (c) => {
    const loaded = await loadOrg(c, "write");
    if (loaded instanceof Response) return loaded;
    const found = await columnOf(deps, loaded.group, c.req.param("column_id"));
    if (!found) return apiError(c, 404, "Not Found");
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
    await putWithAudit(c, deps, deps.store.groupProjects, updated, found.project.version, {
      action: "project.update",
      scope: loaded.group,
      target: `${loaded.group}#project-${numericId(found.project.id)}`,
      detail: { column: name },
    });
    return sendJson(c, columnJson(deps, `orgs/${loaded.group}`, updated, found.column.id));
  });

  api.delete("/orgs/:org/projects/columns/:column_id", async (c) => {
    const loaded = await loadOrg(c, "write");
    if (loaded instanceof Response) return loaded;
    const found = await columnOf(deps, loaded.group, c.req.param("column_id"));
    if (!found) return apiError(c, 404, "Not Found");
    for (const card of (await deps.store.groupProjectCards.list()).filter(
      (candidate) => candidate.columnId === found.column.id,
    )) {
      await deps.store.groupProjectCards.delete(card.id, card.version);
    }
    const updated: ProjectRecord = {
      ...found.project,
      columns: found.project.columns.filter((column) => column.id !== found.column.id),
      version: found.project.version + 1,
      updatedAt: deps.now(),
    };
    await putWithAudit(c, deps, deps.store.groupProjects, updated, found.project.version, {
      action: "project.update",
      scope: loaded.group,
      target: `${loaded.group}#project-${numericId(found.project.id)}`,
      detail: { removed_column: found.column.name },
    });
    return c.body(null, 204);
  });
}
