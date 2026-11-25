import type { Hono } from "hono";

import type { ApiDeps, ApiEnv } from "../helpers";
import { registerReleaseAssets } from "./assets";
import { registerReleaseSettings } from "./settings";

export { safeName } from "./shared";

export function registerReleaseRoutes(api: Hono<ApiEnv>, deps: ApiDeps): void {
  registerReleaseSettings(api, deps);
  registerReleaseAssets(api, deps);
}
