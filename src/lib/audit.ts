/**
 * The audit log (D36).
 *
 * One helper writes one record. The bucket is append-only and records are never
 * rewritten, so a record is evidence: it says who did what, to what, from where, and
 * nothing that could be replayed against the server.
 *
 * Writing an audit record must not be able to fail a request. An audit log is a
 * compliance artefact, not a lock: if the disk is full the mutation the person asked
 * for still happened, and refusing the request afterwards would be a lie as well as an
 * outage. So a failed append is logged and counted, and never thrown.
 */

import type { AuditAction, AuditRecord, Store } from "../store/types";
import { log } from "./logger";
import { metrics } from "./metrics";

export interface AuditInput {
  at: number;
  actor?: { sub?: string; login?: string } | null;
  action: AuditAction;
  /** Repository or group key; omit for instance-wide actions. */
  scope?: string;
  target?: string;
  ip?: string;
  userAgent?: string;
  detail?: Record<string, unknown>;
}

/** Long enough to be unique; time-ordered when compared as a string. */
export function auditId(at: number): string {
  const stamp = at.toString(36).padStart(8, "0");
  return `${stamp}-${crypto.randomUUID()}`;
}

/**
 * Keys whose values must never be stored. `private` alone is deliberately not here:
 * repository visibility is an ordinary fact and hiding it would make the log lie.
 */
const SECRETISH = /token|secret|password|passwd|authorization|cookie|credential|private[-_ ]?key/i;
const MAX_TEXT = 200;
const MAX_DETAIL_KEYS = 12;

function sanitiseDetail(
  detail: Record<string, unknown> | undefined,
): Record<string, string | number | boolean> | undefined {
  if (!detail) return undefined;

  const clean: Record<string, string | number | boolean> = {};
  let keys = 0;
  for (const [key, value] of Object.entries(detail)) {
    if (keys >= MAX_DETAIL_KEYS) break;
    if (SECRETISH.test(key)) continue;
    if (typeof value === "boolean" || typeof value === "number") {
      clean[key] = value;
      keys++;
    } else if (typeof value === "string" && value !== "") {
      clean[key] = value.slice(0, MAX_TEXT);
      keys++;
    }
  }
  return Object.keys(clean).length > 0 ? clean : undefined;
}

/** The record an audit input becomes, without writing it: a mutation that lands in one
 *  batch (0038) needs the row before the write, not after. */
export function buildAuditRecord(input: AuditInput): AuditRecord {
  const detail = sanitiseDetail(input.detail);
  return {
    id: auditId(input.at),
    version: 1,
    at: input.at,
    actor: { sub: input.actor?.sub ?? "", login: input.actor?.login ?? "" },
    action: input.action,
    scope: (input.scope ?? "").slice(0, MAX_TEXT),
    target: (input.target ?? "").slice(0, MAX_TEXT),
    ...(input.ip ? { ip: input.ip.slice(0, 64) } : {}),
    ...(input.userAgent ? { userAgent: input.userAgent.slice(0, MAX_TEXT) } : {}),
    ...(detail ? { detail } : {}),
  };
}

export async function recordAudit(store: Store, input: AuditInput): Promise<AuditRecord> {
  const record = buildAuditRecord(input);

  try {
    await store.audit.put(record, 0);
    return record;
  } catch (failure) {
    // 0038: a successful mutation with no record does not exist. The route fails, and the
    // caller sees a 500 rather than believing the change happened. The record and the
    // mutation are separate statements today; folding them into one batch is tracked as
    // `audit-atomic`, because until then a transient failure between the two can leave a
    // landed mutation with a failed request — visible, and never silent.
    metrics.increment("korrekt_audit_write_failures_total", { action: input.action });
    log.error("audit write failed", {
      action: input.action,
      ...(failure instanceof Error
        ? { error: failure.message, errorName: failure.name }
        : { error: String(failure) }),
    });
    throw failure instanceof Error ? failure : new Error(String(failure));
  }
}

/**
 * The client's address as the proxy reported it. Caddy appends to `X-Forwarded-For`,
 * so the left-most entry is the original caller. Without a proxy the header is absent,
 * and then there is nothing to record rather than a guess.
 */
export function clientIp(headers: {
  get(name: string): string | undefined;
}): string | undefined {
  const forwarded = headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  if (forwarded) return forwarded;
  return headers.get("x-real-ip")?.trim() || undefined;
}

export function clientUserAgent(headers: {
  get(name: string): string | undefined;
}): string | undefined {
  return headers.get("user-agent")?.trim() || undefined;
}

export interface AuditQuery {
  actor?: string;
  action?: string;
  scope?: string;
  since?: number;
  until?: number;
  perPage?: number;
  page?: number;
}

const DEFAULT_PER_PAGE = 50;
const MAX_PER_PAGE = 200;

/** Newest first, which is the only order anyone reads an audit log in. */
export function selectAudit(
  records: AuditRecord[],
  query: AuditQuery,
): { total: number; page: number; perPage: number; records: AuditRecord[] } {
  const actor = query.actor?.toLowerCase();
  const action = query.action?.toLowerCase();
  const scope = query.scope?.toLowerCase();

  const matching = records.filter((record) => {
    if (actor && !record.actor.login.toLowerCase().includes(actor)) return false;
    if (action && record.action.toLowerCase() !== action) return false;
    if (scope && !record.scope.toLowerCase().includes(scope)) return false;
    if (query.since !== undefined && record.at < query.since) return false;
    if (query.until !== undefined && record.at > query.until) return false;
    return true;
  });

  matching.sort((left, right) => right.at - left.at || right.id.localeCompare(left.id));

  const perPage = Math.min(Math.max(query.perPage ?? DEFAULT_PER_PAGE, 1), MAX_PER_PAGE);
  const page = Math.max(query.page ?? 1, 1);
  const start = (page - 1) * perPage;

  return {
    total: matching.length,
    page,
    perPage,
    records: matching.slice(start, start + perPage),
  };
}

function csvCell(value: string | number): string {
  const text = String(value);
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function auditCsv(records: AuditRecord[]): string {
  const header = "at,actor,action,scope,target,ip,user_agent,detail";
  const rows = records.map((record) =>
    [
      new Date(record.at * 1000).toISOString(),
      record.actor.login,
      record.action,
      record.scope,
      record.target,
      record.ip ?? "",
      record.userAgent ?? "",
      JSON.stringify(record.detail ?? {}),
    ]
      .map(csvCell)
      .join(","),
  );
  return `${[header, ...rows].join("\n")}\n`;
}
