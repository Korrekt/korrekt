import { Hono } from "hono";

import { ANONYMOUS_CLAIMS, authenticate } from "../../auth/authenticate";
import { accessFromClaims } from "../../policy/access";
import { apiError, runnerRefusal, unauthorized, type ApiDeps, type ApiEnv } from "./helpers";
import { acceptedScopes } from "./scopes";
import { registerGitDataRoutes, registerContentsRoutes } from "./git-data";
import { registerIssueRoutes } from "./issues";
import { registerPullRoutes } from "./pulls";
import { registerApprovalRuleRoutes } from "./approval-rules";
import { registerIdentityRoutes } from "./identity";
import { registerProposalRoutes } from "./proposals";
import { registerProtectionRoutes } from "./protection";
import { registerNotificationRoutes } from "./notifications";
import { registerSearchRoutes } from "./search";
import { registerReleaseRoutes } from "./releases";
import { registerAdminRoutes } from "./admin";
import { registerSocialRoutes } from "./social";
import { registerHookRoutes } from "./hooks";
import { registerOrgHookRoutes } from "./org-hooks";
import { registerMergeQueueRoutes } from "./queue";
import { registerBlameRoutes } from "./blame";
import { registerRepositoryRoutes } from "./repos";
import { registerTeamRoutes } from "./teams";
import { registerRunRoutes } from "./runs";
import { registerUserRoutes } from "./users";
import { log } from "../../lib/logger";

/**
 * Whether an unauthenticated request may be answered at all.
 *
 * Only reads, and only where the repository is public and known: a private
 * repository must keep answering 401, or its existence leaks. The path is
 * matched without assuming the `/api/v3` mount, because the API host serves
 * the same router unprefixed.
 */
async function publicRead(method: string, path: string, deps: ApiDeps): Promise<boolean> {
  if (method !== "GET" && method !== "HEAD") return false;
  if (/\/repositories$/.test(path)) return true;
  // A profile and the repositories it owns are public: both go through `canRead`.
  if (/\/users\/[^/]+(?:\/repos)?$/.test(path)) return true;
  // Groups that own a public repository, and their teams, are public too; the handler
  // filters by `visibleGroup`.
  if (/\/user\/orgs$/.test(path)) return true;
  if (/\/orgs\/[^/]+(?:\/teams(?:\/[^/]+)?)?$/.test(path)) return true;

  const match = /\/repos\/([^/]+)\/([^/]+)(?:\/|$)/.exec(path);
  if (!match) return false;

  const key = `${decodeURIComponent(match[1] ?? "")}/${decodeURIComponent(match[2] ?? "")}`;
  const meta = await deps.store.repositories.get(key);
  return meta !== undefined && !meta.private;
}

export function createApiV3(deps: ApiDeps): Hono<ApiEnv> {
  const api = new Hono<ApiEnv>();

  // The hook route is mounted elsewhere and never passes through here; these
  // are human and `gh` requests carrying an access token.
  api.use("*", async (c, next) => {
    if (!deps.tokenSecret && !deps.session?.enabled && !deps.tokens) {
      log.error("no token secret configured; refusing every API request");
      return apiError(c, 500, "Server Error");
    }

    const result = await authenticate(c.req.raw.headers, {
      tokenSecret: deps.tokenSecret,
      now: deps.now(),
      isRevoked: deps.isRevoked,
      ...(deps.tokens ? { tokens: deps.tokens } : {}),
      session: deps.session,
    });

    if (!result.ok) {
      // Public repositories are readable without a credential (D31). Everything
      // else still needs one, and nothing anonymous may change state.
      if (await publicRead(c.req.method, c.req.path, deps)) {
        c.set("claims", ANONYMOUS_CLAIMS);
        c.set("access", await accessFromClaims(deps.store, ANONYMOUS_CLAIMS));
        return next();
      }
      log.warn("API authentication refused", { reason: result.reason });
      return unauthorized(c);
    }

    c.set("claims", result.claims);
    c.set("access", await accessFromClaims(deps.store, result.claims));
    // A runner credential reaches the runner protocol and its own repository's reads, and
    // nothing else — the routes that never load a repository (/user, /search, /admin) still
    // have to refuse it (D43).
    const refused = runnerRefusal(c);
    if (refused) return refused;
    await next();
  });

  // Headers every client may read. `gh auth login` refuses a token whose scopes do
  // not include `read:org`, and `gh auth status` prints them; org and team reads are
  // served (`/user/orgs`, `/orgs/:org/teams`), so the claim is true.
  api.use("*", async (c, next) => {
    await next();
    c.header("X-GitHub-Api-Version", "2022-11-28");
    c.header("X-OAuth-Scopes", "repo, read:org, read:user, user:email");
    // What this operation accepts, per operation: `gh` turns a refusal into "needs the X
    // scope", and a blank value is a hint that never fires.
    c.header("X-Accepted-OAuth-Scopes", acceptedScopes(c.req.method, c.req.path));
    c.header("X-RateLimit-Limit", "5000");
    c.header("X-RateLimit-Remaining", "4999");
    c.header("X-RateLimit-Reset", String(Math.floor(deps.now() / 3600) * 3600 + 3600));
    c.header("X-RateLimit-Used", "1");
    c.header("X-RateLimit-Resource", "core");
    c.header("X-GitHub-Request-Id", crypto.randomUUID());
  });

  // Order matters: Hono takes the first route that matches, so a `…/branches/*`
  // handler registered before `…/branches/:branch/protection` swallows it, and `gh`
  // reads a 404 for a branch that is protected. Specific routes go before wildcards.
  registerUserRoutes(api, deps);
  registerRepositoryRoutes(api, deps);
  registerTeamRoutes(api, deps);
  registerRunRoutes(api, deps);
  registerProtectionRoutes(api, deps);
  registerApprovalRuleRoutes(api, deps);
  registerGitDataRoutes(api, deps);
  registerContentsRoutes(api, deps);
  registerIssueRoutes(api, deps);
  registerPullRoutes(api, deps);
  registerProposalRoutes(api, deps);
  registerIdentityRoutes(api, deps);
  registerNotificationRoutes(api, deps);
  registerSearchRoutes(api, deps);
  registerReleaseRoutes(api, deps);
  registerAdminRoutes(api, deps);
  registerSocialRoutes(api, deps);
  registerHookRoutes(api, deps);
  registerOrgHookRoutes(api, deps);
  registerMergeQueueRoutes(api, deps);
  registerBlameRoutes(api, deps);

  api.notFound((c) => apiError(c, 404, "Not Found"));

  api.onError((error, c) => {
    log.error("unhandled API error", { error });
    return apiError(c, 500, "Server Error");
  });

  return api;
}
