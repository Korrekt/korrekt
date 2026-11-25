import type { Hono } from "hono";

import type { TeamRecord } from "../../../store/types";
import { isGroupAdmin } from "../../../policy/access";
import {
  accessOf,
  apiError,
  auditRequest,
  sendJson,
  type ApiContext,
  type ApiDeps,
  type ApiEnv,
} from "../helpers";
import { LOGIN, findTeam, teamJson } from "./shared";

export function registerTeamMembers(api: Hono<ApiEnv>, deps: ApiDeps): void {
  // The membership routes mutate a list on one record. The single writer (D7) makes that
  // safe; the version check catches a stale edit rather than losing it silently.
  const membership = (add: boolean) => async (c: ApiContext) => {
    const claims = c.get("claims");
    const group = (c.req.param("org") ?? "").toLowerCase();
    const team = await findTeam(deps, c, group);
    if (!team) return c.json({ message: "Not Found" }, 404);
    if (!isGroupAdmin(await accessOf(c), group) && !team.maintainers.includes(claims.login)) {
      return apiError(c, 403, "Forbidden");
    }

    const login = c.req.param("login") ?? "";
    if (!LOGIN.test(login)) return apiError(c, 422, "That is not a user handle.");

    const maintainer = c.req.query("role") === "maintainer";
    const members = new Set(team.members);
    const maintainers = new Set(team.maintainers);
    if (add) {
      members.add(login);
      if (maintainer) maintainers.add(login);
    } else {
      members.delete(login);
      maintainers.delete(login);
    }

    const updated: TeamRecord = {
      ...team,
      members: [...members].sort(),
      maintainers: [...maintainers].sort(),
      version: team.version + 1,
      updatedAt: deps.now(),
    };
    await deps.store.teams.put(updated, team.version);
    await auditRequest(c, deps, {
      action: "team.membership",
      claims,
      scope: group,
      target: `${team.id}:${login}`,
      detail: { added: add, maintainer },
    });
    return sendJson(c, teamJson(deps, updated));
  };

  api.put("/orgs/:org/teams/:slug/memberships/:login", membership(true));
  api.delete("/orgs/:org/teams/:slug/memberships/:login", membership(false));
}
