/**
 * Project boards (0085).
 *
 * GitHub's Projects (classic) shape, which is what `gh api` and the older clients address:
 * a project has ordered columns, a card is an issue or a pull, and moving a card is one
 * update. Boards are per repository; an organisation board is a different record and is
 * not invented here.
 *
 * A project id is numeric in every answer, because that is what a client passes back; the
 * store keeps the id as a string like every other record.
 */

import type { Hono } from "hono";

import type { ApiDeps, ApiEnv } from "../helpers";
import { registerProjectBoard } from "./board";
import { registerProjectCards } from "./cards";
import { registerProjectColumns } from "./columns";
import { registerProjectSettings } from "./settings";

export { columnJson, projectJson } from "./shared";

export function registerProjectRoutes(api: Hono<ApiEnv>, deps: ApiDeps): void {
  registerProjectSettings(api, deps);
  registerProjectColumns(api, deps);
  registerProjectCards(api, deps);
  registerProjectBoard(api, deps);
}
