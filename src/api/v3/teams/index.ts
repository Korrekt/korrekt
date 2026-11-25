import type { Hono } from "hono";

import type { ApiDeps, ApiEnv } from "../helpers";
import { registerGroupMembers } from "./members";
import { registerTeamMembers } from "./memberships";
import { registerTeamSettings } from "./settings";
import { registerGroupSettings } from "./groups";
import { registerTeamRepositories } from "./team-repos";

export {
  groupIsPublic,
  groupJson,
  isGroupAdmin,
  isGroupMember,
  teamJson,
  visibleGroup,
} from "./shared";

export function registerTeamRoutes(api: Hono<ApiEnv>, deps: ApiDeps): void {
  registerGroupSettings(api, deps);
  registerGroupMembers(api, deps);
  registerTeamSettings(api, deps);
  registerTeamMembers(api, deps);
  registerTeamRepositories(api, deps);
}
