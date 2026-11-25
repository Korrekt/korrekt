import type { Hono } from "hono";

import type { ApiDeps, ApiEnv } from "../helpers";
import { registerCheckReadRoutes } from "./routes-checks";
import { registerCheckWriteRoutes } from "./routes-check-writes";
import { registerCommitReadRoutes } from "./routes-commits";
import { registerCompareRoutes } from "./routes-compare";
import { registerBranchTagRoutes } from "./routes-branches";
import { registerContentsReadRoutes } from "./contents-read";
import { registerContentsWriteRoutes } from "./contents-write";
import { registerTreeBlobRoutes } from "./routes-trees";
import { registerGitRefRoutes } from "./routes-refs";

export { commitJson } from "./commits";
export { isValidRefName } from "./refs";
export { branchName, commitTimestamp, numericId } from "../helpers";

/**
 * The Git data API: refs, commits, trees, blobs, branches, tags, compare and the checks
 * and statuses a pipeline reports (D38, D41).
 *
 * Registration order is the order the routes were declared in; `commits` (the list) comes
 * before `commits/:sha`, which is the order Hono's matcher was written against.
 */
export function registerGitDataRoutes(api: Hono<ApiEnv>, deps: ApiDeps): void {
  registerGitRefRoutes(api, deps);
  registerCommitReadRoutes(api, deps);
  registerCheckReadRoutes(api, deps);
  registerCheckWriteRoutes(api, deps);
  registerTreeBlobRoutes(api, deps);
  registerBranchTagRoutes(api, deps);
  registerCompareRoutes(api, deps);
}

/** Contents writes are their own registrar because they share one commit helper. */
export function registerContentsRoutes(api: Hono<ApiEnv>, deps: ApiDeps): void {
  registerContentsWriteRoutes(api, deps);
  registerContentsReadRoutes(api, deps);
}

/** The commit list route is registered here because it shares the serializer. */
export function registerCommitListRoutes(api: Hono<ApiEnv>, deps: ApiDeps): void {
  // Kept separate so the repos module does not import this one.
  void api;
  void deps;
}
