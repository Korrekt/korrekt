/**
 * Approval rules as settings (0032), and the requirements of one pull request.
 *
 * These are Korrekt extensions, not GitHub endpoints: a repository has one rule
 * set, edited here, and every protected branch inherits it (0033). Validation
 * happens on write, so an unknown team, a count below one, a pattern that can
 * never match or an exclusive rule that would leave a path uncovered is refused
 * with a sentence rather than discovered at merge time.
 *
 * `accept` is not used; the routes answer JSON in the same shape they accept.
 */

import type { Hono } from "hono";

import type { ApiEnv } from "../helpers";
import { registerPullRequirementRoutes } from "./requirements";
import { registerApprovalRuleSettings } from "./settings";
import type { ApprovalRuleDeps } from "./shared";

export type { ApprovalRuleDeps } from "./shared";

export function registerApprovalRuleRoutes(api: Hono<ApiEnv>, deps: ApprovalRuleDeps): void {
  registerApprovalRuleSettings(api, deps);
  registerPullRequirementRoutes(api, deps);
}
