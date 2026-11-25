import type { Hono } from "hono";

import type { ApiDeps, ApiEnv } from "../helpers";
import { registerRepoHookDeliveries } from "./deliveries";
import { registerRepoSettingsHooks } from "./settings";

export function registerHookRoutes(api: Hono<ApiEnv>, deps: ApiDeps): void {
  registerRepoSettingsHooks(api, deps);
  registerRepoHookDeliveries(api, deps);
}
