import type { Hono } from "hono";

import { auditCsv, selectAudit, type AuditQuery } from "../../lib/audit";
import {
  accessOf,
  apiUrl,
  auditRequest,
  isAdmin,
  sendJson,
  unprocessable,
  type ApiDeps,
  type ApiEnv,
  type ApiContext,
} from "./helpers";

/**
 * Query-string to filter. `since` and `until` accept a unix timestamp or anything
 * `Date.parse` understands, because a person typing a date into a URL should not have to
 * convert it to epoch seconds first.
 */
export function queryFrom(query: Record<string, string | undefined>): AuditQuery {
  const instant = (value: string | undefined): number | undefined => {
    if (!value) return undefined;
    const numeric = Number(value);
    if (Number.isFinite(numeric) && numeric > 0) return Math.floor(numeric);
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? Math.floor(parsed / 1000) : undefined;
  };
  const numeric = (value: string | undefined): number | undefined => {
    if (!value) return undefined;
    const parsed = Number(value);
    return Number.isFinite(parsed) ? Math.trunc(parsed) : undefined;
  };
  return {
    ...(query.actor ? { actor: query.actor } : {}),
    ...(query.action ? { action: query.action } : {}),
    ...(query.scope ? { scope: query.scope } : {}),
    ...(instant(query.since) !== undefined ? { since: instant(query.since) } : {}),
    ...(instant(query.until) !== undefined ? { until: instant(query.until) } : {}),
    ...(numeric(query.per_page) !== undefined ? { perPage: numeric(query.per_page) } : {}),
    ...(numeric(query.page) !== undefined ? { page: numeric(query.page) } : {}),
  };
}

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
    if (!isAdmin(accessOf(c))) {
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
    auditRequest(c, deps, {
      action: "admin.revoke",
      claims: c.get("claims"),
      target: jti,
      detail: { subject: typeof body.sub === "string" ? body.sub : "" },
    });
    return sendJson(c, { jti, revoked: true }, 201);
  });

  api.delete("/admin/revocations/:jti", (c) => {
    const jti = c.req.param("jti");
    const record = deps.store.revocations.get(jti);
    if (record) deps.store.revocations.delete(record.id, record.version);
    return c.body(null, 204);
  });

  // D36: newest first, filtered, and exportable. A record is evidence, so the CSV carries
  // the same fields the JSON does rather than a summary of them.
  api.get("/admin/audit", (c) => {
    const result = selectAudit(deps.store.audit.list(), queryFrom(c.req.query()));
    if (c.req.query("format") === "csv") {
      return c.body(auditCsv(result.records), 200, {
        "content-type": "text/csv; charset=utf-8",
        "content-disposition": 'attachment; filename="audit-log.csv"',
      });
    }
    return sendJson(c, {
      total_count: result.total,
      page: result.page,
      per_page: result.perPage,
      audit_log: result.records,
    });
  });

  /**
   * The mail delivery log (D37). Queued, sent and failed, newest first: an operator asking
   * "did the invitation go out" should not have to read the journal.
   */
  api.get("/admin/mail", (c) => {
    const status = c.req.query("status");
    const records = deps.store.outbox
      .list()
      .filter((record) => !status || record.status === status)
      .sort((left, right) => right.createdAt - left.createdAt)
      .slice(0, 200);
    return sendJson(c, {
      queue: {
        queued: deps.store.outbox.list().filter((r) => r.status === "queued").length,
        sent: deps.store.outbox.list().filter((r) => r.status === "sent").length,
        failed: deps.store.outbox.list().filter((r) => r.status === "failed").length,
      },
      messages: records,
    });
  });

  api.get("/admin/health", (c) =>
    sendJson(c, {
      registry: deps.registry.ready(),
      registry_error: deps.registry.lastError() ?? null,
      corruption: deps.store.corruption() ?? null,
    }),
  );
}
