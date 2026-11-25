import type { Hono } from "hono";

import { loadRepo, sendJson, type ApiDeps, type ApiEnv } from "../helpers";
import { cardJson, columnJson, projectJson, projectOf } from "./shared";

export function registerProjectBoard(api: Hono<ApiEnv>, deps: ApiDeps): void {
  /** What the board page draws: the project's columns, each with its cards. */
  api.get("/repos/:owner/:repo/projects/:project_id/board", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;
    const project = await projectOf(deps, loaded.key, c.req.param("project_id"));
    if (!project) return c.json({ message: "Not Found" }, 404);
    const cards = await deps.store.repo(loaded.key).projectCards.list();
    return sendJson(c, {
      project: projectJson(deps, loaded.key, project),
      columns: await Promise.all(
        project.columns.map(async (column) => ({
          ...columnJson(deps, loaded.key, project, column.id),
          cards: await Promise.all(
            cards
              .filter((card) => card.columnId === column.id)
              .sort((left, right) => left.position - right.position)
              .map((card) => cardJson(deps, loaded.key, card)),
          ),
        })),
      ),
    });
  });
}
