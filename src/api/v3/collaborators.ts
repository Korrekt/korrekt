import type { Hono } from "hono";

import type { CollaboratorRecord, TeamPermission } from "../../store/types";
import {
  accessOf,
  apiError,
  canAdminister,
  deleteWithAudit,
  forbidden,
  loadRepo,
  ownerOf,
  putWithAudit,
  sendJson,
  unprocessable,
  userJson,
  type ApiContext,
  type ApiDeps,
  type ApiEnv,
} from "./helpers";

/**
 * Per-user repository grants (0077).
 *
 * GitHub's shape, because that is what `gh api` and editors address: the three roles this
 * forge has, spelled with GitHub's five names on the way in and its `permissions` object
 * on the way out. A grant is additive with the group- and team-derived access; it can
 * widen, never narrow.
 */

/** GitHub's role names → the three this forge has. Absent means `push`. */
export function permissionFrom(value: string | undefined): TeamPermission | undefined {
  switch (value) {
    case undefined:
    case "":
    case "push":
    case "write":
    case "maintain":
      return "write";
    case "pull":
    case "read":
    case "triage":
      return "read";
    case "admin":
      return "admin";
    default:
      return undefined;
  }
}

function permissionsJson(permission: TeamPermission) {
  return {
    admin: permission === "admin",
    maintain: permission !== "read",
    push: permission !== "read",
    triage: permission !== "read",
    pull: true,
  };
}

const idFor = (repo: string, login: string) => `${repo}:${login}`;

function readJson(c: ApiContext): Promise<Record<string, unknown> | undefined> {
  return c.req
    .json<Record<string, unknown>>()
    .then((value) => (typeof value === "object" && value !== null ? value : undefined))
    .catch(() => undefined);
}

export function registerCollaboratorRoutes(api: Hono<ApiEnv>, deps: ApiDeps): void {
  const requireAdmin = async (c: ApiContext, key: string): Promise<Response | undefined> =>
    canAdminister(await accessOf(c), key)
      ? undefined
      : forbidden(c, "You do not administer this repository.", "admin");

  const grantOf = async (key: string, login: string) =>
    deps.store.collaborators.get(idFor(key, login));

  const collaboratorJson = async (grant: CollaboratorRecord) => ({
    ...(await userJson(deps, grant.login)),
    permissions: permissionsJson(grant.permission),
    role_name: grant.permission,
  });

  api.get("/repos/:owner/:repo/collaborators", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;
    const grants = (await deps.store.collaborators.list()).filter(
      (grant) => grant.repo === loaded.key,
    );
    return sendJson(c, await Promise.all(grants.map(collaboratorJson)));
  });

  // Registered before the plain user route so the longer path is never read as a login.
  api.get("/repos/:owner/:repo/collaborators/:username/permission", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;
    const login = c.req.param("username") ?? "";
    const grant = await grantOf(loaded.key, login);
    // The owner administers the repository without a row; answering that is more useful
    // than a 404 for the one person everybody knows is there.
    if (!grant && login !== ownerOf(loaded.key)) {
      return c.json({ message: "Not Found" }, 404);
    }
    const permission: TeamPermission = grant?.permission ?? "admin";
    return sendJson(c, {
      permission,
      user: await userJson(deps, login),
    });
  });

  api.get("/repos/:owner/:repo/collaborators/:username", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;
    const grant = await grantOf(loaded.key, c.req.param("username") ?? "");
    if (!grant) return c.json({ message: "Not Found" }, 404);
    return sendJson(c, await collaboratorJson(grant));
  });

  api.put("/repos/:owner/:repo/collaborators/:username", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;
    const denied = await requireAdmin(c, loaded.key);
    if (denied) return denied;

    const login = (c.req.param("username") ?? "").trim();
    if (!login || login.includes("/") || login.includes(":")) {
      return unprocessable(c, "A collaborator is named by login.");
    }
    const body = (await readJson(c)) ?? {};
    const permission = permissionFrom(
      typeof body.permission === "string" ? body.permission : undefined,
    );
    if (!permission) {
      return unprocessable(c, "permission must be pull, triage, push, maintain or admin.");
    }

    const current = await grantOf(loaded.key, login);
    const now = deps.now();
    const record: CollaboratorRecord = {
      id: idFor(loaded.key, login),
      version: (current?.version ?? 0) + 1,
      repo: loaded.key,
      login,
      permission,
      createdAt: current?.createdAt ?? now,
      updatedAt: now,
    };
    await putWithAudit(c, deps, deps.store.collaborators, record, current?.version ?? 0, {
      action: "collaborator.update",
      scope: loaded.key,
      target: `${loaded.key}:${login}`,
      detail: { permission },
    });
    // GitHub answers 201 for a new invitation and 204 for a changed grant; this forge
    // grants immediately, so there is no invitation body to return.
    return c.body(null, current ? 204 : 201);
  });

  api.delete("/repos/:owner/:repo/collaborators/:username", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;
    const denied = await requireAdmin(c, loaded.key);
    if (denied) return denied;

    const login = (c.req.param("username") ?? "").trim();
    const current = await grantOf(loaded.key, login);
    if (!current) return apiError(c, 404, "Not Found");
    await deleteWithAudit(c, deps, deps.store.collaborators, current.id, current.version, {
      action: "collaborator.delete",
      scope: loaded.key,
      target: `${loaded.key}:${login}`,
      detail: { permission: current.permission },
    });
    return c.body(null, 204);
  });
}
