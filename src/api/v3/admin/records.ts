import type { Hono } from "hono";

import { auditCsv, selectAudit } from "../../../lib/audit";
import {
  putWithAudit,
  sendJson,
  unprocessable,
  type ApiContext,
  type ApiDeps,
  type ApiEnv,
} from "../helpers";
import { queryFrom } from "./audit-query";

async function readJson(c: ApiContext): Promise<Record<string, any> | undefined> {
  try {
    const value = (await c.req.json()) as unknown;
    return typeof value === "object" && value !== null ? (value as Record<string, any>) : undefined;
  } catch {
    return undefined;
  }
}

export function registerAdminRecords(api: Hono<ApiEnv>, deps: ApiDeps): void {
  api.get("/admin/revocations", async (c) =>
    sendJson(
      c,
      (await deps.store.revocations.list()).map((revocation) => ({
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
    if (await deps.store.revocations.has(jti)) {
      return c.json({ message: "That token is already revoked." }, 409);
    }
    // Revocation and its record in one write (0038). A revocation nobody can attribute
    // is the case the audit log exists for.
    await putWithAudit(
      c,
      deps,
      deps.store.revocations,
      {
        id: jti,
        sub: typeof body.sub === "string" ? body.sub : "",
        exp: typeof body.exp === "number" ? body.exp : deps.now() + 86_400,
        revokedAt: deps.now(),
        ...(typeof body.reason === "string" ? { reason: body.reason } : {}),
        version: 1,
      },
      0,
      {
        action: "admin.revoke",
        claims: c.get("claims"),
        target: jti,
        detail: { subject: typeof body.sub === "string" ? body.sub : "" },
      },
    );
    return sendJson(c, { jti, revoked: true }, 201);
  });

  api.delete("/admin/revocations/:jti", async (c) => {
    const jti = c.req.param("jti");
    const record = await deps.store.revocations.get(jti);
    if (record) await deps.store.revocations.delete(record.id, record.version);
    return c.body(null, 204);
  });

  // D36: newest first, filtered, and exportable. A record is evidence, so the CSV carries
  // the same fields the JSON does rather than a summary of them.
  api.get("/admin/audit", async (c) => {
    const result = selectAudit(await deps.store.audit.list(), queryFrom(c.req.query()));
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
  api.get("/admin/mail", async (c) => {
    const status = c.req.query("status");
    const records = (await deps.store.outbox.list())
      .filter((record) => !status || record.status === status)
      .sort((left, right) => right.createdAt - left.createdAt)
      .slice(0, 200);
    return sendJson(c, {
      queue: {
        queued: (await deps.store.outbox.list()).filter((r) => r.status === "queued").length,
        sent: (await deps.store.outbox.list()).filter((r) => r.status === "sent").length,
        failed: (await deps.store.outbox.list()).filter((r) => r.status === "failed").length,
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
