import type { Hono } from "hono";

import {
  apiUrl,
  isAdmin,
  sendJson,
  unprocessable,
  type ApiDeps,
  type ApiEnv,
  type ApiContext,
} from "./helpers";

async function readJson(c: ApiContext): Promise<Record<string, any> | undefined> {
  try {
    const value = (await c.req.json()) as unknown;
    return typeof value === "object" && value !== null
      ? (value as Record<string, any>)
      : undefined;
  } catch {
    return undefined;
  }
}

export function registerAdminRoutes(api: Hono<ApiEnv>, deps: ApiDeps): void {
  api.use("/admin/*", async (c, next) => {
    if (!isAdmin(c.get("claims"))) {
      return c.json({ message: "Not Found" }, 404);
    }
    await next();
  });

  api.get("/admin/status", (c) =>
    sendJson(c, {
      repositories: deps.store.repositories.list().length,
      revocations: deps.store.revocations.list().length,
      notifications: deps.store.notifications.list().length,
      corruption: deps.store.corruption() ?? null,
      registry: {
        ready: deps.registry.ready(),
        repositories: deps.registry.keys().length,
        error: deps.registry.lastError() ?? null,
      },
      version: deps.ghesVersion,
      url: apiUrl(deps, "/admin/status"),
    }),
  );

  api.get("/admin/repositories", (c) =>
    sendJson(
      c,
      deps.store.repositories.list().map((repository) => ({
        key: repository.key,
        description: repository.description,
        private: repository.private,
        archived: repository.archived,
        default_branch: repository.defaultBranch,
        created_at: repository.createdAt,
        updated_at: repository.updatedAt,
        created_by: repository.createdBy.login,
        url: apiUrl(deps, `/repos/${repository.key}`),
      })),
    ),
  );

  api.get("/admin/revocations", (c) =>
    sendJson(
      c,
      deps.store.revocations.list().map((revocation) => ({
        jti: revocation.id,
        sub: revocation.sub,
        exp: revocation.exp,
        revoked_at: revocation.revokedAt,
        reason: revocation.reason ?? null,
      })),
    ),
  );

  api.post("/admin/revocations", async (c) => {
    const body = await readJson(c);
    const jti = typeof body?.jti === "string" ? body.jti.trim() : "";
    if (!body || !jti) return unprocessable(c, "jti is required.");
    if (deps.store.revocations.has(jti)) {
      return c.json({ message: "That token is already revoked." }, 409);
    }
    deps.store.revocations.put(
      {
        id: jti,
        sub: typeof body.sub === "string" ? body.sub : "",
        exp: typeof body.exp === "number" ? body.exp : deps.now() + 86_400,
        revokedAt: deps.now(),
        ...(typeof body.reason === "string" ? { reason: body.reason } : {}),
        version: 1,
      },
      0,
    );
    return sendJson(c, { jti, revoked: true }, 201);
  });

  api.delete("/admin/revocations/:jti", (c) => {
    const jti = c.req.param("jti");
    const record = deps.store.revocations.get(jti);
    if (record) deps.store.revocations.delete(record.id, record.version);
    return c.body(null, 204);
  });

  api.get("/admin/health", (c) =>
    sendJson(c, {
      registry: deps.registry.ready(),
      registry_error: deps.registry.lastError() ?? null,
      corruption: deps.store.corruption() ?? null,
    }),
  );
}
