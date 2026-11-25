import type { Hono } from "hono";

import { type TeamPermission, type TeamRecord, visibilityOf } from "../../../store/types";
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
import { findTeam, readBody, visibleGroup } from "./shared";

export function registerTeamRepositories(api: Hono<ApiEnv>, deps: ApiDeps): void {
  /**
   * Repository grants for a team. GitHub calls these "team repositories" and `gh` reaches
   * them through the same three routes, so the shape is GitHub's, not ours.
   *
   * A grant is additive: a team member gains this repository, and nothing here removes
   * access the group already gave them. That is deliberate — an access model whose rules
   * can both grant and revoke is one where a mistake locks people out of their own work.
   */
  const manageable = async (c: ApiContext, group: string): Promise<TeamRecord | Response> => {
    const team = await findTeam(deps, c, group);
    if (!team) return c.json({ message: "Not Found" }, 404);
    if (
      !isGroupAdmin(await accessOf(c), group) &&
      !team.maintainers.includes(c.get("claims").login)
    ) {
      return apiError(c, 403, "Forbidden");
    }
    return team;
  };

  api.get("/orgs/:org/teams/:slug/repos", async (c) => {
    const group = (c.req.param("org") ?? "").toLowerCase();
    if (!(await visibleGroup(deps, await accessOf(c), group)))
      return c.json({ message: "Not Found" }, 404);
    const team = await findTeam(deps, c, group);
    if (!team) return c.json({ message: "Not Found" }, 404);

    const granted: Array<{ repo: string; permission: TeamPermission }> = [];
    for (const grant of team.repositories ?? []) {
      if (await deps.store.repositories.get(grant.repo)) granted.push(grant);
    }
    const grants = granted;
    return sendJson(c, {
      total_count: grants.length,
      repositories: await Promise.all(
        grants.map(async (grant) => {
          const meta = await deps.store.repositories.get(grant.repo);
          return {
            id: 0,
            node_id: grant.repo,
            name: grant.repo.split("/")[1],
            full_name: grant.repo,
            owner: { login: group, type: "Organization" },
            private: meta ? visibilityOf(meta) !== "public" : false,
            visibility: meta ? visibilityOf(meta) : "organisation",
            html_url: `${deps.publicUrl}/${grant.repo}`,
            default_branch: meta?.defaultBranch ?? "main",
            // Korrekt extension: the permission this grant carries.
            permission: grant.permission,
            role_name: grant.permission === "read" ? "pull" : grant.permission,
          };
        }),
      ),
    });
  });

  api.put("/orgs/:org/teams/:slug/repos/:owner/:repo", async (c) => {
    const claims = c.get("claims");
    const group = (c.req.param("org") ?? "").toLowerCase();
    const team = await manageable(c, group);
    if (team instanceof Response) return team;

    const key = `${c.req.param("owner")}/${c.req.param("repo")}`.toLowerCase();
    if (!(await deps.store.repositories.get(key))) return apiError(c, 404, "Not Found");
    if (!isGroupAdmin(await accessOf(c), group) && team.group !== key.split("/")[0]) {
      // A team only manages what its own group owns; a grant across groups would be an
      // access path nobody administers.
      return apiError(c, 422, "A team can only be given repositories its group owns.");
    }

    const body = readBody(await c.req.json().catch(() => undefined)) ?? {};
    const requested = typeof body.permission === "string" ? body.permission : "read";
    const permission: TeamPermission =
      requested === "admin"
        ? "admin"
        : requested === "maintain" || requested === "write" || requested === "push"
          ? "write"
          : "read";

    const repositories = (team.repositories ?? []).filter((grant) => grant.repo !== key);
    repositories.push({ repo: key, permission });
    const updated: TeamRecord = {
      ...team,
      repositories: repositories.sort((left, right) => left.repo.localeCompare(right.repo)),
      version: team.version + 1,
      updatedAt: deps.now(),
    };
    await deps.store.teams.put(updated, team.version);
    await auditRequest(c, deps, {
      action: "team.repositories",
      claims,
      scope: group,
      target: `${team.id}:${key}`,
      detail: { permission },
    });
    return c.body(null, 204);
  });

  api.delete("/orgs/:org/teams/:slug/repos/:owner/:repo", async (c) => {
    const claims = c.get("claims");
    const group = (c.req.param("org") ?? "").toLowerCase();
    const team = await manageable(c, group);
    if (team instanceof Response) return team;

    const key = `${c.req.param("owner")}/${c.req.param("repo")}`.toLowerCase();
    const updated: TeamRecord = {
      ...team,
      repositories: (team.repositories ?? []).filter((grant) => grant.repo !== key),
      version: team.version + 1,
      updatedAt: deps.now(),
    };
    await deps.store.teams.put(updated, team.version);
    await auditRequest(c, deps, {
      action: "team.repositories",
      claims,
      scope: group,
      target: `${team.id}:${key}`,
      detail: { removed: true },
    });
    return c.body(null, 204);
  });
}
