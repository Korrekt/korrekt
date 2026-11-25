/**
 * Group webhooks (D42).
 *
 * A group hook receives the events of every repository the group owns, which is the
 * difference that makes it worth having: a group with thirty repositories otherwise needs
 * thirty hooks pointing at the same URL. The delivery machinery is the repository one —
 * same signing, same headers, same delivery log — with `organization` added to the payload
 * and `organization` as the installation target.
 */

import type { Hono } from "hono";

import type { ApiDeps, ApiEnv } from "../helpers";
import { registerOrgHookDeliveries } from "./deliveries";
import { registerOrgHookSettings } from "./hooks";

export function registerOrgHookRoutes(api: Hono<ApiEnv>, deps: ApiDeps): void {
  registerOrgHookSettings(api, deps);
  registerOrgHookDeliveries(api, deps);
}
