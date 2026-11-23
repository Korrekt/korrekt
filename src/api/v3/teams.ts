import type { Hono } from "hono";

import {
  type GroupRecord,
  type TeamPermission,
  type TeamRecord,
  visibilityOf,
} from "../../store/types";
import { auditCsv, selectAudit } from "../../lib/audit";
import { isGroupAdmin, membershipSource, type Access, type GroupSource } from "../../policy/access";
import { queryFrom } from "./admin";
import {
  accessOf,
  apiError,
  apiUrl,
  actorFromClaims,
  auditRequest,
  iso,
  sendJson,
  userJson,
  type ApiContext,
  type ApiDeps,
  type ApiEnv,
} from "./helpers";

/**
 * Groups and teams (D32).
 *
 * A group is one top-level namespace — no sub-groups, so a key is a single path segment
 * by construction. Who may administer a group still comes from claims (D5); teams exist
 * because review routing needs a named set of people, and that set is not something the
 * IdP has to know about.
 */

const KEY = /^[a-z0-9][a-z0-9._-]{0,62}$/;
const SLUG = /^[a-z0-9][a-z0-9-]{0,62}$/;
const LOGIN = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/;

export { isGroupAdmin } from "../../policy/access";

/** A member is a reader: they may see the group, administer nothing. */
export function isGroupMember(access: Access, group: string): boolean {
  return isGroupAdmin(access, group) || access.reads.has(group);
}

/** A group with no public repository is private, exactly like the repositories in it. */
export async function groupIsPublic(deps: ApiDeps, group: string): Promise<boolean> {
  for (const meta of await deps.store.repositories.list()) {
    if (meta.key.split("/")[0] === group && visibilityOf(meta) === "public") return true;
  }
  return false;
}

export function teamJson(deps: ApiDeps, team: TeamRecord): Record<string, unknown> {
  const base = apiUrl(deps, `/orgs/${team.group}/teams/${team.slug}`);
  return {
    id: 0,
    node_id: `${team.group}/${team.slug}`,
    name: team.name,
    slug: team.slug,
    description: team.description,
    url: base,
    html_url: `${deps.publicUrl}/groups/${team.group}/teams/${team.slug}`,
    members_url: `${base}/members{/member}`,
    repositories_url: `${base}/repos`,
    permission: team.maintainers.length > 0 ? "push" : "pull",
    members_count: team.members.length,
    maintainers_count: team.maintainers.length,
    // Korrekt extension: the arrays GitHub returns through separate endpoints.
    members: team.members,
    maintainers: team.maintainers,
    repositories: team.repositories ?? [],
    group: team.group,
  };
}

export function groupJson(
  deps: ApiDeps,
  group: string,
  record: GroupRecord | undefined,
): Record<string, unknown> {
  const base = apiUrl(deps, `/orgs/${group}`);
  return {
    login: group,
    id: 0,
    node_id: `group:${group}`,
    url: base,
    repos_url: `${base}/repos`,
    events_url: `${base}/events`,
    hooks_url: `${base}/hooks`,
    issues_url: `${base}/issues`,
    members_url: `${base}/members{/member}`,
    public_members_url: `${base}/public_members{/member}`,
    avatar_url: `${deps.publicUrl}/avatars/${group}`,
    description: record?.description ?? "",
    name: record?.name ?? group,
    company: null,
    blog: "",
    location: null,
    email: null,
    twitter_username: null,
    is_verified: false,
    has_organization_projects: false,
    has_repository_projects: false,
    public_repos: 0,
    public_gists: 0,
    followers: 0,
    following: 0,
    html_url: `${deps.publicUrl}/groups/${group}`,
    created_at: iso(record?.createdAt ?? deps.now()),
    updated_at: iso(record?.createdAt ?? deps.now()),
    type: "Organization",
    // Korrekt extension: the stored record, when there is one.
    ...(record ? { display_name: record.name, has_record: true } : { has_record: false }),
  };
}

function readBody(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : undefined;
}

function text(value: unknown, max: number): string | undefined {
  return typeof value === "string" ? value.trim().slice(0, max) : undefined;
}

export async function visibleGroup(deps: ApiDeps, access: Access, group: string): Promise<boolean> {
  return isGroupMember(access, group) || (await groupIsPublic(deps, group));
}

export function registerTeamRoutes(api: Hono<ApiEnv>, deps: ApiDeps): void {
  /** Every group applies: the stored ones, plus the namespaces the caller's claims name. */
  api.get("/user/orgs", async (c) => {
    const claims = c.get("claims");
    const keys = new Set<string>();
    for (const record of await deps.store.groups.list()) keys.add(record.key);
    for (const meta of await deps.store.repositories.list()) keys.add(meta.key.split("/")[0] ?? "");
    for (const team of await deps.store.teams.list()) {
      if (team.members.includes(claims.login)) keys.add(team.group);
    }

    const visible: string[] = [];
    for (const key of keys) {
      if (key && (await visibleGroup(deps, await accessOf(c), key))) visible.push(key);
    }

    const items = (
      await Promise.all(
        visible.map(async (key) => groupJson(deps, key, await deps.store.groups.get(key))),
      )
    ).sort((left, right) => String(left.login).localeCompare(String(right.login)));

    return sendJson(c, items);
  });

  // The group record is presentation only: creating it never creates a namespace, because
  // the namespace is the claim (D5). An admin may edit any; a writer edits their own.
  api.patch("/orgs/:org", async (c) => {
    const claims = c.get("claims");
    const group = (c.req.param("org") ?? "").toLowerCase();
    if (!isGroupAdmin(await accessOf(c), group)) return apiError(c, 403, "Forbidden");

    const body = readBody(await c.req.json().catch(() => undefined));
    if (!body) return apiError(c, 422, "A JSON body is required.");

    const existing = await deps.store.groups.get(group);
    const requestedSource =
      body.membership_source === "idp" || body.membership_source === "korrekt"
        ? body.membership_source
        : undefined;
    const source: GroupSource =
      requestedSource ??
      (existing ? membershipSource(existing) : (deps.membershipDefault ?? "idp"));

    // Switching a group to Korrekt-managed must not lock out the person switching it, and
    // with an empty roster it would: instance admins aside, nobody could administer it.
    const admins = new Set(existing?.admins ?? []);
    const members = new Set(existing?.members ?? []);
    if (!existing && source === "korrekt") {
      admins.add(claims.login);
      members.add(claims.login);
    }
    if (existing && source === "korrekt" && admins.size === 0) admins.add(claims.login);

    const record: GroupRecord = {
      id: group,
      version: (existing?.version ?? 0) + 1,
      key: group,
      name: text(body.name, 80) || existing?.name || group,
      description: text(body.description, 500) ?? existing?.description ?? "",
      membershipSource: source,
      members: [...members].sort(),
      admins: [...admins].sort(),
      createdAt: existing?.createdAt ?? deps.now(),
      createdBy: existing?.createdBy ?? actorFromClaims(claims, deps.publicUrl),
    };
    await deps.store.groups.put(record, existing?.version ?? 0);
    await auditRequest(c, deps, {
      action: existing ? "group.update" : "group.create",
      claims,
      scope: group,
      target: group,
      detail: {
        membership_source: source,
        ...(requestedSource && existing && membershipSource(existing) !== requestedSource
          ? { membership_source_before: membershipSource(existing) }
          : {}),
      },
    });
    return sendJson(c, groupJson(deps, group, record));
  });

  /**
   * Deleting a group. A group with repositories is refused rather than emptied: those
   * repositories exist in Enroute, and silently orphaning them would leave state nobody
   * administers. Delete or move them first, then the group.
   */
  api.delete("/orgs/:org", async (c) => {
    const claims = c.get("claims");
    const group = (c.req.param("org") ?? "").toLowerCase();
    if (!isGroupAdmin(await accessOf(c), group)) return apiError(c, 403, "Forbidden");

    const owned = (await deps.store.repositories.list()).filter(
      (meta) => meta.key.split("/")[0] === group,
    );
    if (owned.length > 0) {
      return apiError(
        c,
        422,
        `This group still owns ${owned.length} ${owned.length === 1 ? "repository" : "repositories"}. Delete them first.`,
      );
    }

    const record = await deps.store.groups.get(group);
    if (!record) return apiError(c, 404, "Not Found");

    const teams = (await deps.store.teams.list()).filter((team) => team.group === group);
    for (const team of teams) await deps.store.teams.delete(team.id, team.version);
    await deps.store.groups.delete(group, record.version);

    await auditRequest(c, deps, {
      action: "group.delete",
      claims,
      scope: group,
      target: group,
      detail: { teams: teams.length },
    });
    return c.body(null, 204);
  });

  /**
   * The group's slice of the audit log (D36). Group-level actions carry the group key as
   * their scope, and repository actions carry `group/repo`, so one prefix covers both.
   */
  api.get("/orgs/:org/audit-log", async (c) => {
    const claims = c.get("claims");
    const group = (c.req.param("org") ?? "").toLowerCase();
    if (!isGroupAdmin(await accessOf(c), group)) return apiError(c, 403, "Forbidden");

    const matching = (await deps.store.audit.list()).filter(
      (record) => record.scope === group || record.scope.startsWith(`${group}/`),
    );
    const result = selectAudit(matching, queryFrom(c.req.query()));
    if (c.req.query("format") === "csv") {
      return c.body(auditCsv(result.records), 200, {
        "content-type": "text/csv; charset=utf-8",
        "content-disposition": `attachment; filename="${group}-audit-log.csv"`,
      });
    }
    return sendJson(c, {
      total_count: result.total,
      page: result.page,
      per_page: result.perPage,
      audit_log: result.records,
    });
  });

  // ── group membership (D36) ─────────────────────────────────────────────
  // The roster is only authoritative when the group says so; the routes stay available on
  // an IdP-managed group so the roster can be prepared before the switch is flipped, but a
  // write there answers 409 rather than pretending to change access.

  const refuseUnlessKorrekt = (record: GroupRecord | undefined) =>
    record !== undefined && membershipSource(record) === "idp";

  api.get("/orgs/:org/members", async (c) => {
    const access = await accessOf(c);
    const group = (c.req.param("org") ?? "").toLowerCase();
    if (!(await visibleGroup(deps, access, group))) return c.json({ message: "Not Found" }, 404);
    const record = await deps.store.groups.get(group);
    const logins = new Set<string>([...(record?.members ?? []), ...(record?.admins ?? [])]);
    // On an IdP-managed group the roster is empty by definition, so the answer is the
    // people the IdP named — read from the same claims the group page uses.
    if (membershipSource(record) === "idp") {
      for (const claim of c.get("claims").groups) {
        const match = /^korrekt:([^:]+):(read|write)$/.exec(claim);
        if (match?.[1] === group) logins.add(c.get("claims").login);
      }
    }
    const items = await Promise.all(
      [...logins]
        .sort((left, right) => left.localeCompare(right))
        .map((login) => userJson(deps, login, c.get("claims"))),
    );
    return sendJson(c, items);
  });

  api.get("/orgs/:org/members/:login", async (c) => {
    const access = await accessOf(c);
    const group = (c.req.param("org") ?? "").toLowerCase();
    const login = c.req.param("login") ?? "";
    if (!(await visibleGroup(deps, access, group))) return c.json({ message: "Not Found" }, 404);
    const record = await deps.store.groups.get(group);
    const known = (record?.members ?? []).includes(login) || (record?.admins ?? []).includes(login);
    if (!known) return c.json({ message: "Not Found" }, 404);
    return c.body(null, 204);
  });

  const membershipChange = (add: boolean) => async (c: ApiContext) => {
    const access = await accessOf(c);
    const group = (c.req.param("org") ?? "").toLowerCase();
    if (!isGroupAdmin(access, group)) return apiError(c, 403, "Forbidden");

    const login = c.req.param("login") ?? "";
    if (!LOGIN.test(login)) return apiError(c, 422, "That is not a user handle.");

    const record = await deps.store.groups.get(group);
    if (!record) return apiError(c, 404, "Not Found");
    if (refuseUnlessKorrekt(record)) {
      return apiError(
        c,
        409,
        "This group's membership comes from the identity provider. Switch it to Korrekt-managed in the group settings first.",
      );
    }

    const body = await c.req.json().catch(() => ({}) as Record<string, unknown>);
    const wantsAdmin = (body as { role?: unknown }).role === "admin";
    const members = new Set(record.members ?? []);
    const admins = new Set(record.admins ?? []);

    if (add) {
      members.add(login);
      if (wantsAdmin) admins.add(login);
      else admins.delete(login);
    } else {
      members.delete(login);
      admins.delete(login);
    }

    // Removing the last admin would leave the group unadministrable by anyone but an
    // instance admin, which is a trap, not a feature.
    if (admins.size === 0) {
      return apiError(
        c,
        422,
        "A Korrekt-managed group needs at least one admin; add another admin first.",
      );
    }

    const updated: GroupRecord = {
      ...record,
      members: [...members].sort(),
      admins: [...admins].sort(),
      version: record.version + 1,
    };
    await deps.store.groups.put(updated, record.version);
    await auditRequest(c, deps, {
      action: "group.membership",
      claims: c.get("claims"),
      scope: group,
      target: `${group}:${login}`,
      detail: { added: add, admin: wantsAdmin && add },
    });
    return c.body(null, 204);
  };

  api.put("/orgs/:org/memberships/:login", membershipChange(true));
  api.delete("/orgs/:org/memberships/:login", membershipChange(false));

  /** Where this group's membership comes from, and who is on the roster. */
  api.get("/orgs/:org/membership-source", async (c) => {
    const access = await accessOf(c);
    const group = (c.req.param("org") ?? "").toLowerCase();
    if (!(await visibleGroup(deps, access, group))) return c.json({ message: "Not Found" }, 404);
    const record = await deps.store.groups.get(group);
    return sendJson(c, {
      membership_source: membershipSource(record),
      members: record?.members ?? [],
      admins: record?.admins ?? [],
    });
  });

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

  const findTeam = async (c: ApiContext, group: string) => {
    const slug = c.req.param("slug") ?? "";
    return deps.store.teams.get(`${group}/${slug}`);
  };

  api.get("/orgs/:org/teams/:slug", async (c) => {
    const claims = c.get("claims");
    const group = (c.req.param("org") ?? "").toLowerCase();
    if (!(await visibleGroup(deps, await accessOf(c), group)))
      return c.json({ message: "Not Found" }, 404);
    const team = await findTeam(c, group);
    if (!team) return c.json({ message: "Not Found" }, 404);
    return sendJson(c, teamJson(deps, team));
  });

  api.patch("/orgs/:org/teams/:slug", async (c) => {
    const claims = c.get("claims");
    const group = (c.req.param("org") ?? "").toLowerCase();
    const team = await findTeam(c, group);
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
    const team = await findTeam(c, group);
    if (!team) return c.json({ message: "Not Found" }, 404);
    await deps.store.teams.delete(team.id, team.version);
    await auditRequest(c, deps, { action: "team.delete", claims, scope: group, target: team.id });
    return c.body(null, 204);
  });

  // The membership routes mutate a list on one record. The single writer (D7) makes that
  // safe; the version check catches a stale edit rather than losing it silently.
  const membership = (add: boolean) => async (c: ApiContext) => {
    const claims = c.get("claims");
    const group = (c.req.param("org") ?? "").toLowerCase();
    const team = await findTeam(c, group);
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

  /**
   * Repository grants for a team. GitHub calls these "team repositories" and `gh` reaches
   * them through the same three routes, so the shape is GitHub's, not ours.
   *
   * A grant is additive: a team member gains this repository, and nothing here removes
   * access the group already gave them. That is deliberate — an access model whose rules
   * can both grant and revoke is one where a mistake locks people out of their own work.
   */
  const manageable = async (c: ApiContext, group: string): Promise<TeamRecord | Response> => {
    const team = await findTeam(c, group);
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
    const team = await findTeam(c, group);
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
