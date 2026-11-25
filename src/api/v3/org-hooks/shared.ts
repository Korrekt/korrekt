import type { GroupWebhookRecord } from "../../../store/types";
import { isGroupAdmin } from "../../../policy/access";
import { accessOf, apiUrl, iso, type ApiContext, type ApiDeps } from "../helpers";

export const SUPPORTED_EVENTS = new Set([
  "push",
  "issues",
  "issue_comment",
  "pull_request",
  "pull_request_review",
  "pull_request_review_comment",
  "release",
  "repository",
  "*",
]);
export const MAX_HOOKS = 20;

export function numericId(): string {
  const digest = new Bun.CryptoHasher("sha256").update(crypto.randomUUID()).digest("hex");
  return String(Number.parseInt(digest.slice(0, 8), 16) % 2_000_000_000);
}

export function hookJson(deps: ApiDeps, hook: GroupWebhookRecord) {
  const base = `/orgs/${hook.group}/hooks/${hook.id}`;
  return {
    type: "Organization",
    id: Number(hook.id),
    name: "web",
    active: hook.active,
    events: hook.events,
    config: { content_type: "json", insecure_ssl: "0", url: hook.url },
    updated_at: iso(hook.updatedAt),
    created_at: iso(hook.createdAt),
    url: apiUrl(deps, base),
    ping_url: apiUrl(deps, `${base}/pings`),
    deliveries_url: apiUrl(deps, `${base}/deliveries`),
    last_response: {
      code: hook.lastStatus ?? null,
      status:
        hook.lastStatus === undefined
          ? "unused"
          : hook.lastStatus >= 200 && hook.lastStatus < 300
            ? "ok"
            : "failed",
      message: null,
      duration: 0,
    },
  };
}

export function eventsFrom(value: unknown): string[] | undefined {
  if (value === undefined) return ["push"];
  if (!Array.isArray(value) || value.length === 0) return undefined;
  const events = value.filter((entry): entry is string => typeof entry === "string");
  if (events.length !== value.length) return undefined;
  if (events.some((event) => !SUPPORTED_EVENTS.has(event))) return undefined;
  return [...new Set(events)];
}

export function readJson(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : undefined;
}

/**
 * Group admin: a hook can post a group's events anywhere, so installing one is an
 * admin's decision. The access object is the one resolved for this request (D36), not a
 * second opinion built from claims.
 */
export async function canManage(c: ApiContext, group: string): Promise<boolean> {
  return isGroupAdmin(await accessOf(c), group);
}

export async function findHook(
  deps: ApiDeps,
  group: string,
  id: string,
): Promise<GroupWebhookRecord | undefined> {
  return (await deps.store.groupWebhooks.list()).find(
    (hook) => hook.group === group && hook.id === id,
  );
}
