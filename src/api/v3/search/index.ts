import type { Hono } from "hono";

import type { ApiDeps, ApiEnv } from "../helpers";
import { registerCodeSearch } from "./code";
import { registerCommitSearch } from "./commits";
import { registerIssueSearch } from "./issues";
import { registerRepositorySearch } from "./repositories";
import { registerUserSearch } from "./users";

export function registerSearchRoutes(api: Hono<ApiEnv>, deps: ApiDeps): void {
  registerCodeSearch(api, deps);
  registerCommitSearch(api, deps);
  registerRepositorySearch(api, deps);
  registerIssueSearch(api, deps);
  registerUserSearch(api, deps);
}
