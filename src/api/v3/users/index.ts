import type { Hono } from "hono";

import type { ApiDeps, ApiEnv } from "../helpers";
import { registerDiscoveryRoutes } from "./discovery";
import { registerUserProfiles } from "./profile";
import { registerRootRoutes } from "./root";

export function registerUserRoutes(api: Hono<ApiEnv>, deps: ApiDeps): void {
  registerRootRoutes(api, deps);
  registerUserProfiles(api, deps);
  registerDiscoveryRoutes(api, deps);
}
