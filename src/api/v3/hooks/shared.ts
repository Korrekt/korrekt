import type { WebhookDeliveryRecord, WebhookRecord } from "../../../store/types";
import { apiUrl, iso, isoDelivery, type ApiContext, type ApiDeps } from "../helpers";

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

export function hookJson(deps: ApiDeps, key: string, hook: WebhookRecord) {
  return {
    type: "Repository",
    id: Number(hook.id),
    name: "web",
    active: hook.active,
    events: hook.events,
    config: {
      content_type: "json",
      insecure_ssl: "0",
      url: hook.url,
    },
    updated_at: iso(hook.updatedAt),
    created_at: iso(hook.createdAt),
    url: apiUrl(deps, `/repos/${key}/hooks/${hook.id}`),
    ping_url: apiUrl(deps, `/repos/${key}/hooks/${hook.id}/pings`),
    test_url: apiUrl(deps, `/repos/${key}/hooks/${hook.id}/test`),
    deliveries_url: apiUrl(deps, `/repos/${key}/hooks/${hook.id}/deliveries`),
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

export function deliveryJson(deps: ApiDeps, key: string, delivery: WebhookDeliveryRecord) {
  let payload: unknown = delivery.requestBody;
  try {
    payload = JSON.parse(delivery.requestBody);
  } catch {
    // A redelivered body that is not JSON is still worth showing verbatim.
  }
  return {
    id: Number.parseInt(
      new Bun.CryptoHasher("sha256").update(delivery.id).digest("hex").slice(0, 8),
      16,
    ),
    // The GUID is stable across retries, so the log groups a delivery's attempts the way
    // a receiver deduplicating on this header sees them.
    guid: delivery.deliveryId ?? delivery.id,
    ...(delivery.attempt !== undefined ? { attempt: delivery.attempt } : {}),
    status: delivery.ok ? "OK" : "failed",
    status_code: delivery.status,
    event: delivery.event,
    action: delivery.action ?? null,
    duration: delivery.durationMs,
    created_at: isoDelivery(delivery.createdAt),
    url: apiUrl(deps, `/repos/${key}/hooks/${delivery.webhookId}/deliveries/${delivery.id}`),
    request: {
      headers: { "content-type": "application/json" },
      payload,
    },
    response: {
      status: delivery.status === 0 ? "no response" : String(delivery.status),
      headers: {},
      payload: delivery.responseBody,
    },
    ...(delivery.error ? { error: delivery.error } : {}),
    ...(delivery.redeliveryOf ? { redelivery: true } : {}),
  };
}

export async function hookFromParam(
  deps: ApiDeps,
  key: string,
  id: string,
): Promise<WebhookRecord | undefined> {
  if (!deps.webhooks) return undefined;
  return (await deps.store.repo(key).webhooks.list()).find((hook) => hook.id === id);
}

export async function readJson(c: ApiContext): Promise<Record<string, unknown> | undefined> {
  try {
    const value = (await c.req.json()) as unknown;
    return typeof value === "object" && value !== null
      ? (value as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

export function eventsFrom(value: unknown): string[] | undefined {
  if (value === undefined) return ["push"];
  if (!Array.isArray(value) || value.length === 0) return undefined;
  const events = value.filter((entry): entry is string => typeof entry === "string");
  if (events.length !== value.length) return undefined;
  if (events.some((event) => !SUPPORTED_EVENTS.has(event))) return undefined;
  return [...new Set(events)];
}
