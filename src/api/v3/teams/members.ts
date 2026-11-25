import type { Hono } from "hono";

import type { GroupRecord } from "../../../store/types";
import { isGroupAdmin, membershipSource } from "../../../policy/access";
import {
  accessOf,
  apiError,
  auditRequest,
  sendJson,
  userJson,
  type ApiContext,
  type ApiDeps,
  type ApiEnv,
} from "../helpers";
import { LOGIN, visibleGroup } from "./shared";

export function registerGroupMembers(api: Hono<ApiEnv>, deps: ApiDeps): void {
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
}
