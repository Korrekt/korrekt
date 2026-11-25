import type { Hono } from "hono";

import { apiError, sendJson, type ApiDeps, type ApiEnv } from "../helpers";
import { columnJson, projectJson } from "../projects";
import { cardJson, loadOrg, projectOf, visibleCards } from "./shared";

export function registerGroupProjectBoard(api: Hono<ApiEnv>, deps: ApiDeps): void {
  /** What the board page draws: the columns, each with its cards. */
  api.get("/orgs/:org/projects/:project_id/board", async (c) => {
    const loaded = await loadOrg(c, "read");
    if (loaded instanceof Response) return loaded;
    const project = await projectOf(deps, loaded.group, c.req.param("project_id"));
    if (!project) return apiError(c, 404, "Not Found");
    const cards = await visibleCards(
      deps,
      loaded.access,
      await deps.store.groupProjectCards.list(),
    );
    return sendJson(c, {
      project: projectJson(deps, `orgs/${loaded.group}`, project),
      columns: await Promise.all(
        project.columns.map(async (column) => ({
          ...columnJson(deps, `orgs/${loaded.group}`, project, column.id),
          cards: await Promise.all(
            cards
              .filter((card) => card.columnId === column.id)
              .sort((left, right) => left.position - right.position)
              .map((card) => cardJson(deps, loaded.group, card)),
          ),
        })),
      ),
    });
  });
}
