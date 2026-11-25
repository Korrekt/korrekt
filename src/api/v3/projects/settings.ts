import type { Hono } from "hono";

import type { ProjectRecord } from "../../../store/types";
import {
  deleteWithAudit,
  loadRepo,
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
import { projectJson, projectOf, readJson } from "./shared";

export function registerProjectSettings(api: Hono<ApiEnv>, deps: ApiDeps): void {
  api.get("/repos/:owner/:repo/projects", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;
    const projects = (await deps.store.repo(loaded.key).projects.list()).sort(
      (left, right) => left.createdAt - right.createdAt,
    );
    const page = pagination(c);
    setLink(c, projects.length, page);
    return sendJson(
      c,
      paginate(projects, page).map((project) => projectJson(deps, loaded.key, project)),
    );
  });

  api.post("/repos/:owner/:repo/projects", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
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
      name,
      body: typeof body.body === "string" ? body.body : "",
      state: "open",
      // A new board opens with the three columns every board starts with, in the order
      // work moves: nothing, doing, done. Renaming and reordering are edits of this list.
      columns: [
        { id: crypto.randomUUID(), name: "Todo" },
        { id: crypto.randomUUID(), name: "In progress" },
        { id: crypto.randomUUID(), name: "Done" },
      ],
      createdBy: c.get("claims").login,
      createdAt: now,
      updatedAt: now,
    };
    await putWithAudit(c, deps, deps.store.repo(loaded.key).projects, project, 0, {
      action: "project.create",
      scope: loaded.key,
      target: `${loaded.key}#project-${numericId(id)}`,
      detail: { name },
    });
    return sendJson(c, projectJson(deps, loaded.key, project), 201);
  });

  api.get("/repos/:owner/:repo/projects/:project_id", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;
    const project = await projectOf(deps, loaded.key, c.req.param("project_id"));
    if (!project) return c.json({ message: "Not Found" }, 404);
    return sendJson(c, projectJson(deps, loaded.key, project));
  });

  api.patch("/repos/:owner/:repo/projects/:project_id", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;
    const project = await projectOf(deps, loaded.key, c.req.param("project_id"));
    if (!project) return c.json({ message: "Not Found" }, 404);
    const body = (await readJson(c)) ?? {};

    const updated: ProjectRecord = {
      ...project,
      ...(typeof body.name === "string" && body.name.trim() ? { name: body.name.trim() } : {}),
      ...(typeof body.body === "string" ? { body: body.body } : {}),
      ...(body.state === "open" || body.state === "closed" ? { state: body.state } : {}),
      version: project.version + 1,
      updatedAt: deps.now(),
    };
    await putWithAudit(c, deps, deps.store.repo(loaded.key).projects, updated, project.version, {
      action: "project.update",
      scope: loaded.key,
      target: `${loaded.key}#project-${numericId(project.id)}`,
      detail: { state: updated.state },
    });
    return sendJson(c, projectJson(deps, loaded.key, updated));
  });

  api.delete("/repos/:owner/:repo/projects/:project_id", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;
    const repo = deps.store.repo(loaded.key);
    const project = await projectOf(deps, loaded.key, c.req.param("project_id"));
    if (!project) return c.json({ message: "Not Found" }, 404);

    // The cards are the board's, so they go with it. Deleting the project last keeps a
    // failed pass recoverable: a retry finds the project and finishes the cards.
    for (const card of (await repo.projectCards.list()).filter(
      (candidate) => candidate.projectId === project.id,
    )) {
      await repo.projectCards.delete(card.id, card.version);
    }
    await deleteWithAudit(c, deps, repo.projects, project.id, project.version, {
      action: "project.delete",
      scope: loaded.key,
      target: `${loaded.key}#project-${numericId(project.id)}`,
      detail: { name: project.name },
    });
    return c.body(null, 204);
  });
}
