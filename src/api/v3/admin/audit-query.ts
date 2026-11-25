import type { AuditQuery } from "../../../lib/audit";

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
