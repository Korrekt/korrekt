import { clientIp, clientUserAgent, recordAudit } from "../../lib/audit";
import type { AuditAction } from "../../store/types";
import type { WebContext, WebDeps } from "./types";

/**
 * Audit an action that only exists in the browser (D36): sign-in, sign-out, token
 * minting, device approval. Everything else is recorded by the API route both UIs share.
 */
export async function auditWeb(
  c: WebContext,
  deps: WebDeps,
  input: {
    action: AuditAction;
    claims?: { sub: string; login: string } | null;
    scope?: string;
    target?: string;
    detail?: Record<string, unknown>;
  },
): Promise<void> {
  const header = (name: string) => c.req.header(name);
  const ip = clientIp({ get: header });
  const userAgent = clientUserAgent({ get: header });
  await recordAudit(deps.deps.store, {
    at: deps.now(),
    actor: input.claims ? { sub: input.claims.sub, login: input.claims.login } : null,
    action: input.action,
    ...(input.scope ? { scope: input.scope } : {}),
    ...(input.target ? { target: input.target } : {}),
    ...(ip ? { ip } : {}),
    ...(userAgent ? { userAgent } : {}),
    ...(input.detail ? { detail: input.detail } : {}),
  });
}
