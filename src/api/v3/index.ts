import { Hono } from "hono";

import { ANONYMOUS_CLAIMS, authenticate } from "../../auth/authenticate";
import { accessFromClaims } from "../../policy/access";
import {
  apiError,
  runnerRefusal,
  scopeDenied,
  unauthorized,
  type ApiDeps,
  type ApiEnv,
} from "./helpers";
import { acceptedScopes, scopesAllow } from "./scopes";
import { enforceBudget, rateResourceOf } from "../rate-limit";
import { createMemoryApiUsageStore } from "../../store/api-usage";
import { visibilityOf } from "../../store/types";
import { TOKEN_SCOPES } from "../../auth/scopes";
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
import { registerCollaboratorRoutes } from "./collaborators";
import { registerArchiveRoutes } from "./archive";
import { registerReactionRoutes } from "./reactions";
import { registerDependencyRoutes } from "./dependencies";
import { registerFeedRoutes } from "./feeds";
import { registerSigningKeyRoutes } from "./signing-keys";
import { registerBlockRoutes } from "./blocks";
import { registerGroupProjectRoutes } from "./group-projects";
import { registerProjectRoutes } from "./projects";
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

  // Feeds: a public feed is readable without a credential, and each handler decides —
  // the timeline and current-user feeds answer 401 themselves (0084).
  if (/\/feeds(?:\/|$)/.test(path)) return true;

  const match = /\/repos\/([^/]+)\/([^/]+)(?:\/|$)/.exec(path);
  if (!match) return false;

  const key = `${decodeURIComponent(match[1] ?? "")}/${decodeURIComponent(match[2] ?? "")}`;
  const meta = await deps.store.repositories.get(key);
  return meta !== undefined && visibilityOf(meta) === "public";
}

export function createApiV3(deps: ApiDeps): Hono<ApiEnv> {
  const api = new Hono<ApiEnv>();
  // A deployment that serves the API has a store-backed counter (0007). The JSONL double
  // used by hook-only tests has no table to write, and a process-local counter is the
  // honest answer there rather than pretending the budget survives a replica it does not
  // have. Resolve it onto the shared options object rather than copying: a caller that
  // adjusts these options after building the app still owns the object every route reads.
  if (!deps.usage) deps.usage = createMemoryApiUsageStore();

  // Registered first so its headers are written even when a later middleware refuses
  // before calling `next()`: a 403 or a 429 still says what the operation accepts and how
  // much budget is left. `gh auth login` refuses a token whose `X-OAuth-Scopes` lacks
  // `read:org`, and org and team reads are served, so a complete token's claim is true.
  api.use("*", async (c, next) => {
    c.header("X-GitHub-Request-Id", crypto.randomUUID());
    await next();
    c.header("X-GitHub-Api-Version", "2022-11-28");
    const scopes = c.get("scopes");
    if (scopes) c.header("X-OAuth-Scopes", scopes.join(", "));
    // A signed machine credential has no scope list, and in a store with no registry it
    // is the only credential `gh auth login` can get (0067). Report the ceiling the
    // verifier accepts there; a session and an anonymous caller get no OAuth header.
    else if (c.get("credential") === "machine") {
      c.header("X-OAuth-Scopes", TOKEN_SCOPES.join(", "));
    }
    // What this operation accepts, per operation: `gh` turns a refusal into "needs the X
    // scope", and a blank value is a hint that never fires.
    c.header("X-Accepted-OAuth-Scopes", acceptedScopes(c.req.method, c.req.path));
  });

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
    const resource = rateResourceOf(c.req.path);

    if (!result.ok) {
      // Public repositories are readable without a credential (D31). Everything
      // else still needs one, and nothing anonymous may change state.
      if (await publicRead(c.req.method, c.req.path, deps)) {
        c.set("claims", ANONYMOUS_CLAIMS);
        c.set("credential", "anonymous");
        const refused = await enforceBudget(c, deps, {
          claims: ANONYMOUS_CLAIMS,
          authenticated: false,
          resource,
        });
        if (refused) return refused;
        c.set("access", await accessFromClaims(deps.store, ANONYMOUS_CLAIMS));
        return next();
      }
      // A 401 is a request too: charge it against the anonymous budget so a caller
      // cannot probe the API for free, and so the response carries real headers.
      const refused = await enforceBudget(c, deps, {
        claims: ANONYMOUS_CLAIMS,
        authenticated: false,
        resource,
      });
      if (refused) return refused;
      log.warn("API authentication refused", { reason: result.reason });
      return unauthorized(c);
    }

    c.set("claims", result.claims);
    c.set("credential", result.credential);
    if (result.scopes) c.set("scopes", result.scopes);

    const refused = await enforceBudget(c, deps, {
      claims: result.claims,
      authenticated: true,
      resource,
    });
    if (refused) return refused;

    // A personal access token is a ceiling under the account (0069). A session is the
    // account and is not checked; a machine credential carries its own narrowing. This
    // runs before the route so a narrow token cannot spend a store read on a write it
    // will not be allowed to make.
    if (result.credential === "token") {
      const required = acceptedScopes(c.req.method, c.req.path);
      if (!scopesAllow(result.scopes ?? [], required)) {
        return scopeDenied(c, required, result.scopes ?? []);
      }
    }

    c.set("access", await accessFromClaims(deps.store, result.claims));
    // A runner credential reaches the runner protocol and its own repository's reads, and
    // nothing else — the routes that never load a repository (/user, /search, /admin) still
    // have to refuse it (D43).
    const runner = runnerRefusal(c);
    if (runner) return runner;
    await next();
  });

  // Order matters: Hono takes the first route that matches, so a `…/branches/*`
  // handler registered before `…/branches/:branch/protection` swallows it, and `gh`
  // reads a 404 for a branch that is protected. Specific routes go before wildcards.
  registerUserRoutes(api, deps);
  registerRepositoryRoutes(api, deps);
  registerTeamRoutes(api, deps);
  registerCollaboratorRoutes(api, deps);
  registerArchiveRoutes(api, deps);
  registerReactionRoutes(api, deps);
  registerDependencyRoutes(api, deps);
  registerFeedRoutes(api, deps);
  registerSigningKeyRoutes(api, deps);
  registerBlockRoutes(api, deps);
  registerGroupProjectRoutes(api, deps);
  registerProjectRoutes(api, deps);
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
