import type { Hono } from "hono";

import type { TeamRecord } from "../../../store/types";
import { isGroupAdmin } from "../../../policy/access";
import { accessOf, apiError, auditRequest, sendJson, type ApiDeps, type ApiEnv } from "../helpers";
import { SLUG, findTeam, readBody, teamJson, text, visibleGroup } from "./shared";

export function registerTeamSettings(api: Hono<ApiEnv>, deps: ApiDeps): void {
  api.get("/orgs/:org/teams", async (c) => {
    const claims = c.get("claims");
    const group = (c.req.param("org") ?? "").toLowerCase();
    if (!(await visibleGroup(deps, await accessOf(c), group)))
      return c.json({ message: "Not Found" }, 404);
    const teams = (await deps.store.teams.list())
      .filter((team) => team.group === group)
      .sort((left, right) => left.name.localeCompare(right.name));
    return sendJson(
      c,
      teams.map((team) => teamJson(deps, team)),
    );
  });

  api.post("/orgs/:org/teams", async (c) => {
    const claims = c.get("claims");
    const group = (c.req.param("org") ?? "").toLowerCase();
    if (!isGroupAdmin(await accessOf(c), group)) return apiError(c, 403, "Forbidden");

    const body = readBody(await c.req.json().catch(() => undefined));
    if (!body) return apiError(c, 422, "A JSON body is required.");

    const name = text(body.name, 80);
    const slug = (
      text(body.slug, 63) ||
      name?.toLowerCase().replace(/[^a-z0-9]+/g, "-") ||
      ""
    ).replace(/-+$/, "");
    if (!name || !slug) return apiError(c, 422, "A team name is required.");
    if (!SLUG.test(slug)) {
      return apiError(c, 422, "A team slug may contain lowercase letters, digits and hyphens.");
    }

    const id = `${group}/${slug}`;
    if (await deps.store.teams.has(id)) {
      return apiError(c, 422, "That team already exists in this group.");
    }

    const now = deps.now();
    const team: TeamRecord = {
      id,
      version: 1,
      group,
      slug,
      name,
      description: text(body.description, 500) ?? "",
      members: [claims.login].filter(Boolean),
      maintainers: [claims.login].filter(Boolean),
      createdAt: now,
      updatedAt: now,
    };
    await deps.store.teams.put(team, 0);
    await auditRequest(c, deps, {
      action: "team.create",
      claims,
      scope: group,
      target: id,
      detail: { members: team.members.length },
    });
    return sendJson(c, teamJson(deps, team), 201);
  });

  api.get("/orgs/:org/teams/:slug", async (c) => {
    const claims = c.get("claims");
    const group = (c.req.param("org") ?? "").toLowerCase();
    if (!(await visibleGroup(deps, await accessOf(c), group)))
      return c.json({ message: "Not Found" }, 404);
    const team = await findTeam(deps, c, group);
    if (!team) return c.json({ message: "Not Found" }, 404);
    return sendJson(c, teamJson(deps, team));
  });

  api.patch("/orgs/:org/teams/:slug", async (c) => {
    const claims = c.get("claims");
    const group = (c.req.param("org") ?? "").toLowerCase();
    const team = await findTeam(deps, c, group);
    if (!team) return c.json({ message: "Not Found" }, 404);
    if (!isGroupAdmin(await accessOf(c), group) && !team.maintainers.includes(claims.login)) {
      return apiError(c, 403, "Forbidden");
    }

    const body = readBody(await c.req.json().catch(() => undefined));
    if (!body) return apiError(c, 422, "A JSON body is required.");

    const updated: TeamRecord = {
      ...team,
      name: text(body.name, 80) || team.name,
      description: text(body.description, 500) ?? team.description,
      version: team.version + 1,
      updatedAt: deps.now(),
    };
    await deps.store.teams.put(updated, team.version);
    await auditRequest(c, deps, { action: "team.update", claims, scope: group, target: team.id });
    return sendJson(c, teamJson(deps, updated));
  });

  api.delete("/orgs/:org/teams/:slug", async (c) => {
    const claims = c.get("claims");
    const group = (c.req.param("org") ?? "").toLowerCase();
    if (!isGroupAdmin(await accessOf(c), group)) return apiError(c, 403, "Forbidden");
    const team = await findTeam(deps, c, group);
    if (!team) return c.json({ message: "Not Found" }, 404);
    await deps.store.teams.delete(team.id, team.version);
    await auditRequest(c, deps, { action: "team.delete", claims, scope: group, target: team.id });
    return c.body(null, 204);
  });
}
