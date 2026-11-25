/**
 * Identity routes (0003).
 *
 * Two registrations, because they live on opposite sides of authentication:
 *
 *   - `registerIdentityRoutes(api, deps)` — the authenticated tier: managing your own
 *     passkeys, and the administrator's provider, settings and recovery routes. It is
 *     called from `createApiV3` beside the other `register*Routes` calls.
 *   - `createIdentityPublicRouter(deps)` — the ceremonies a signed-out person needs:
 *     passkey assertion, one-time code sign-in, and each OIDC provider's
 *     start/callback. It is mounted on the app (`/auth`) because the API middleware
 *     refuses every request without a credential.
 *
 * Failures from the identity service carry a status. The route never echoes the
 * underlying reason: "wrong challenge" and "wrong signature" are the same answer to
 * the caller, and different lines in the log.
 */

import type { Hono } from "hono";

import type { ApiDeps, ApiEnv } from "../helpers";
import { registerIdentityAdminRoutes, registerIdentityAdminSignInCodeRoute } from "./admin";
import { registerPasskeyRoutes } from "./passkeys";
import { registerSignInCodeRoutes } from "./sign-in-codes";

export { browserClaims } from "./shared";
export { createIdentityPublicRouter } from "./public";
export type { IdentityPublicOptions } from "./public";

export function registerIdentityRoutes(api: Hono<ApiEnv>, deps: ApiDeps): void {
  // Hono matches in registration order. The original declared the administrator's
  // other routes, then the person's sign-in code, then the administrator's own code;
  // the last one therefore has its own registrar.
  registerPasskeyRoutes(api, deps);
  registerIdentityAdminRoutes(api, deps);
  registerSignInCodeRoutes(api, deps);
  registerIdentityAdminSignInCodeRoute(api, deps);
}
