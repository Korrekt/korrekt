import type { Hono } from "hono";

import type { GroupRecord } from "../../../store/types";
import { auditCsv, selectAudit } from "../../../lib/audit";
import { removeAvatar } from "../../../store/avatars";
import { isGroupAdmin, membershipSource } from "../../../policy/access";
import { queryFrom } from "../admin";
import {
  accessOf,
  apiError,
  actorFromClaims,
  auditRequest,
  sendJson,
  type ApiDeps,
  type ApiEnv,
} from "../helpers";
import { groupJson, readBody, text, visibleGroup } from "./shared";

export function registerGroupSettings(api: Hono<ApiEnv>, deps: ApiDeps): void {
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
    const source =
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
    // 0108: the group's picture is its own record in the avatars collection, and nothing
    // would ever read it again.
    await removeAvatar(deps.store, group);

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
}
