import type { Hono } from "hono";

import type { ApiDeps, ApiEnv } from "../helpers";
import { registerActionRoutes } from "./routes-actions";
import { registerArtifactRoutes } from "./artifacts";
import { registerRunControlRoutes } from "./routes-run-control";
import { registerRunCoreRoutes } from "./routes-runs";
import { registerRunnerRoutes } from "./routes-runner";
import { registerRunnerJobRoutes } from "./routes-runner-jobs";
import { registerRunLogRoutes } from "./routes-logs";

/**
 * The run API and the runner protocol (D38, D41).
 *
 * Registration order is the order the routes were declared in: the run list answers before
 * its `/actions` mirror, and the runner protocol is last.
 */
export function registerRunRoutes(api: Hono<ApiEnv>, deps: ApiDeps): void {
  registerRunCoreRoutes(api, deps);
  registerActionRoutes(api, deps);
  registerRunLogRoutes(api, deps);
  registerRunControlRoutes(api, deps);
  registerArtifactRoutes(api, deps);
  registerRunnerRoutes(api, deps);
  registerRunnerJobRoutes(api, deps);
}
