import type { Hono } from "hono";

import type { ApiDeps, ApiEnv } from "../helpers";
import { registerRepositoryCreation } from "./create";
import { registerRepositoryDeletion } from "./destroy";
import { listRepositoriesFor } from "./list";
import { registerRepositoryMirror } from "./mirror";
import { registerRepositoryMirrorRuns } from "./mirror-run";
import { registerRepositorySettings } from "./settings";

export { bootstrapDefaultProtection, normaliseTopics } from "./shared";
export {
  createRepositoryRecord,
  type RepositoryCreateOutcome,
  type RepositoryCreateRequest,
} from "./create";
export { listRepositoriesFor } from "./list";

export function registerRepositoryRoutes(api: Hono<ApiEnv>, deps: ApiDeps): void {
  // GitHub's public listing. Anonymous callers reach it without a credential, so it can
  // never include a private repository, whatever groups the caller holds.
  api.get("/repositories", (c) => listRepositoriesFor(c, deps, undefined, { publicOnly: true }));

  api.get("/user/repos", (c) => listRepositoriesFor(c, deps));
  api.get("/users/:login/repos", (c) => listRepositoriesFor(c, deps, c.req.param("login")));

  registerRepositoryCreation(api, deps);
  registerRepositorySettings(api, deps);
  registerRepositoryMirror(api, deps);
  registerRepositoryMirrorRuns(api, deps);
  registerRepositoryDeletion(api, deps);
}
