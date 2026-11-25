import type { Hono } from "hono";

import type { ProjectRecord } from "../../../store/types";
import {
  apiError,
  deleteWithAudit,
  numericId,
  paginate,
  pagination,
  putWithAudit,
  sendJson,
  setLink,
  unprocessable,
  type ApiDeps,
  type ApiEnv,
} from "../helpers";
import { projectJson } from "../projects";
import { loadOrg, projectOf, readJson } from "./shared";

export function registerGroupProjectSettings(api: Hono<ApiEnv>, deps: ApiDeps): void {
  api.get("/orgs/:org/projects", async (c) => {
    const loaded = await loadOrg(c, "read");
    if (loaded instanceof Response) return loaded;
    const projects = (await deps.store.groupProjects.list())
      .filter((project) => project.group === loaded.group)
      .sort((left, right) => left.createdAt - right.createdAt);
    const page = pagination(c);
    setLink(c, projects.length, page);
    return sendJson(
      c,
      paginate(projects, page).map((project) => projectJson(deps, `orgs/${loaded.group}`, project)),
    );
  });

  api.post("/orgs/:org/projects", async (c) => {
    const loaded = await loadOrg(c, "write");
    if (loaded instanceof Response) return loaded;
    const body = (await readJson(c)) ?? {};
    const name = typeof body.name === "string" ? body.name.trim() : "";
    if (!name) return unprocessable(c, "name is required.");
    if (name.length > 100) return unprocessable(c, "name is at most 100 characters.");

    const now = deps.now();
    const id = crypto.randomUUID();
    const project: ProjectRecord = {
      id,
      version: 1,
      group: loaded.group,
      name,
      body: typeof body.body === "string" ? body.body : "",
      state: "open",
      // The same three columns a repository board opens with (0085), so the two kinds of
      // board behave identically from the first click.
      columns: [
        { id: crypto.randomUUID(), name: "Todo" },
        { id: crypto.randomUUID(), name: "In progress" },
        { id: crypto.randomUUID(), name: "Done" },
      ],
      createdBy: c.get("claims").login,
      createdAt: now,
      updatedAt: now,
    };
    await putWithAudit(c, deps, deps.store.groupProjects, project, 0, {
      action: "project.create",
      scope: loaded.group,
      target: `${loaded.group}#project-${numericId(id)}`,
      detail: { name, owner: "organisation" },
    });
    return sendJson(c, projectJson(deps, `orgs/${loaded.group}`, project), 201);
  });

  api.get("/orgs/:org/projects/:project_id", async (c) => {
    const loaded = await loadOrg(c, "read");
    if (loaded instanceof Response) return loaded;
    const project = await projectOf(deps, loaded.group, c.req.param("project_id"));
    if (!project) return apiError(c, 404, "Not Found");
    return sendJson(c, projectJson(deps, `orgs/${loaded.group}`, project));
  });

  api.patch("/orgs/:org/projects/:project_id", async (c) => {
    const loaded = await loadOrg(c, "write");
    if (loaded instanceof Response) return loaded;
    const project = await projectOf(deps, loaded.group, c.req.param("project_id"));
    if (!project) return apiError(c, 404, "Not Found");
    const body = (await readJson(c)) ?? {};
    const name = typeof body.name === "string" ? body.name.trim() : project.name;
    if (!name) return unprocessable(c, "name cannot be empty.");
    const state =
      body.state === "closed" ? "closed" : body.state === "open" ? "open" : project.state;

    const updated: ProjectRecord = {
      ...project,
      name,
      state,
      body: typeof body.body === "string" ? body.body : project.body,
      version: project.version + 1,
      updatedAt: deps.now(),
    };
    await putWithAudit(c, deps, deps.store.groupProjects, updated, project.version, {
      action: "project.update",
      scope: loaded.group,
      target: `${loaded.group}#project-${numericId(project.id)}`,
      detail: { state },
    });
    return sendJson(c, projectJson(deps, `orgs/${loaded.group}`, updated));
  });

  api.delete("/orgs/:org/projects/:project_id", async (c) => {
    const loaded = await loadOrg(c, "write");
    if (loaded instanceof Response) return loaded;
    const project = await projectOf(deps, loaded.group, c.req.param("project_id"));
    if (!project) return apiError(c, 404, "Not Found");
    // Cards first, so a failed pass is recoverable by retrying (0085's rule).
    for (const card of (await deps.store.groupProjectCards.list()).filter(
      (candidate) => candidate.projectId === project.id,
    )) {
      await deps.store.groupProjectCards.delete(card.id, card.version);
    }
    await deleteWithAudit(c, deps, deps.store.groupProjects, project.id, project.version, {
      action: "project.delete",
      scope: loaded.group,
      target: `${loaded.group}#project-${numericId(project.id)}`,
      detail: { name: project.name },
    });
    return c.body(null, 204);
  });
}
