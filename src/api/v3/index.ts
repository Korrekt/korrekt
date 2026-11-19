import { Hono } from "hono";

import { authenticate } from "../../auth/authenticate";
import {
  apiError,
  unauthorized,
  type ApiDeps,
  type ApiEnv,
} from "./helpers";
import { registerGitDataRoutes, registerContentsRoutes } from "./git-data";
import { registerIssueRoutes } from "./issues";
import { registerPullRoutes } from "./pulls";
import { registerProtectionRoutes } from "./protection";
import { registerNotificationRoutes } from "./notifications";
import { registerSearchRoutes } from "./search";
import { registerReleaseRoutes } from "./releases";
import { registerAdminRoutes } from "./admin";
import { registerSocialRoutes } from "./social";
import { registerHookRoutes } from "./hooks";
import { registerMergeQueueRoutes } from "./queue";
import { registerBlameRoutes } from "./blame";
import { registerRepositoryRoutes } from "./repos";
import { registerUserRoutes } from "./users";
import { log } from "../../lib/logger";

export function createApiV3(deps: ApiDeps): Hono<ApiEnv> {
  const api = new Hono<ApiEnv>();

  // The hook route is mounted elsewhere and never passes through here; these
  // are human and `gh` requests carrying an access token.
  api.use("*", async (c, next) => {
    if (!deps.tokenSecret && !deps.session?.enabled) {
      log.error("no token secret configured; refusing every API request");
      return apiError(c, 500, "Server Error");
    }

    const result = await authenticate(c.req.raw.headers, {
      tokenSecret: deps.tokenSecret,
      now: deps.now(),
      isRevoked: deps.isRevoked,
      session: deps.session,
    });

    if (!result.ok) {
      log.warn("API authentication refused", { reason: result.reason });
      return unauthorized(c);
    }

    c.set("claims", result.claims);
    await next();
  });

  // Headers every client may read. `gh auth status` reads the scopes.
  api.use("*", async (c, next) => {
    await next();
    c.header("X-GitHub-Api-Version", "2022-11-28");
    c.header("X-OAuth-Scopes", "repo, read:user, user:email");
    c.header("X-Accepted-OAuth-Scopes", "");
    c.header("X-RateLimit-Limit", "5000");
    c.header("X-RateLimit-Remaining", "4999");
    c.header("X-RateLimit-Reset", String(Math.floor(deps.now() / 3600) * 3600 + 3600));
    c.header("X-RateLimit-Used", "1");
    c.header("X-RateLimit-Resource", "core");
    c.header("X-GitHub-Request-Id", crypto.randomUUID());
  });

  registerUserRoutes(api, deps);
  registerRepositoryRoutes(api, deps);
  registerGitDataRoutes(api, deps);
  registerContentsRoutes(api, deps);
  registerIssueRoutes(api, deps);
  registerPullRoutes(api, deps);
  registerProtectionRoutes(api, deps);
  registerNotificationRoutes(api, deps);
  registerSearchRoutes(api, deps);
  registerReleaseRoutes(api, deps);
  registerAdminRoutes(api, deps);
  registerSocialRoutes(api, deps);
  registerHookRoutes(api, deps);
  registerMergeQueueRoutes(api, deps);
  registerBlameRoutes(api, deps);

  api.notFound((c) => apiError(c, 404, "Not Found"));

  api.onError((error, c) => {
    log.error("unhandled API error", { error });
    return apiError(c, 500, "Server Error");
  });

  return api;
}
