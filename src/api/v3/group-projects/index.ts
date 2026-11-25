/**
 * Organisation boards (0088), which supersede 0085's repository-only scope.
 *
 * A board owned by an organisation draws work from every repository that organisation owns,
 * so a card names its repository and the reader is the organisation's reader. The shape is
 * the repository board's with one word changed, because a second kind of board with a
 * different vocabulary would be two features to learn.
 */

import type { Hono } from "hono";

import type { ApiDeps, ApiEnv } from "../helpers";
import { registerGroupProjectBoard } from "./board";
import { registerGroupProjectCards } from "./cards";
import { registerGroupProjectColumns } from "./columns";
import { registerGroupProjectSettings } from "./settings";

export function registerGroupProjectRoutes(api: Hono<ApiEnv>, deps: ApiDeps): void {
  registerGroupProjectSettings(api, deps);
  registerGroupProjectColumns(api, deps);
  registerGroupProjectCards(api, deps);
  registerGroupProjectBoard(api, deps);
}
