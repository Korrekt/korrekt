/**
 * Group webhooks (D42).
 *
 * A group hook receives the events of every repository the group owns, which is the
 * difference that makes it worth having: a group with thirty repositories otherwise needs
 * thirty hooks pointing at the same URL. The delivery machinery is the repository one —
 * same signing, same headers, same delivery log — with `organization` added to the payload
 * and `organization` as the installation target.
 */

import type { Hono } from "hono";

import type { GroupWebhookRecord, WebhookRecord } from "../../store/types";
import { isGroupAdmin } from "../../policy/access";
import {
  accessOf,
  apiError,
  auditRequest,
  apiUrl,
  iso,
  isoDelivery,
  pagination,
  paginate,
  sendJson,
  setLink,
  unprocessable,
  type ApiContext,
  type ApiDeps,
  type ApiEnv,
} from "./helpers";

const SUPPORTED_EVENTS = new Set([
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
const MAX_HOOKS = 20;

function numericId(): string {
  const digest = new Bun.CryptoHasher("sha256").update(crypto.randomUUID()).digest("hex");
  return String(Number.parseInt(digest.slice(0, 8), 16) % 2_000_000_000);
}

function hookJson(deps: ApiDeps, hook: GroupWebhookRecord) {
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

function eventsFrom(value: unknown): string[] | undefined {
  if (value === undefined) return ["push"];
  if (!Array.isArray(value) || value.length === 0) return undefined;
  const events = value.filter((entry): entry is string => typeof entry === "string");
  if (events.length !== value.length) return undefined;
  if (events.some((event) => !SUPPORTED_EVENTS.has(event))) return undefined;
  return [...new Set(events)];
}

function readJson(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : undefined;
}

export function registerOrgHookRoutes(api: Hono<ApiEnv>, deps: ApiDeps): void {
  /**
   * Group admin: a hook can post a group's events anywhere, so installing one is an
   * admin's decision. The access object is the one resolved for this request (D36), not a
   * second opinion built from claims.
   */
  const canManage = async (c: ApiContext, group: string): Promise<boolean> =>
    isGroupAdmin(await accessOf(c), group);

  const find = async (
    group: string,
    id: string,
  ): Promise<GroupWebhookRecord | undefined> =>
    (await deps.store.groupWebhooks.list()).find(
      (hook) => hook.group === group && hook.id === id,
    );

  api.get("/orgs/:org/hooks", async (c) => {
    const group = (c.req.param("org") ?? "").toLowerCase();
    if (!(await canManage(c, group))) return apiError(c, 403, "Forbidden");

    const hooks = (await deps.store.groupWebhooks.list())
      .filter((hook) => hook.group === group)
      .sort((left, right) => Number(right.id) - Number(left.id));
    const page = pagination(c);
    setLink(c, hooks.length, page);
    return sendJson(c, paginate(hooks, page).map((hook) => hookJson(deps, hook)));
  });

  api.post("/orgs/:org/hooks", async (c) => {
    const claims = c.get("claims");
    const group = (c.req.param("org") ?? "").toLowerCase();
    if (!(await canManage(c, group))) return apiError(c, 403, "Forbidden");
    if (!deps.webhooks) return apiError(c, 500, "Webhooks are not configured");

    const body = readJson(await c.req.json().catch(() => undefined));
    if (!body) return unprocessable(c, "A JSON body is required.");
    const config =
      typeof body.config === "object" && body.config !== null
        ? (body.config as Record<string, unknown>)
        : undefined;
    const url = typeof config?.url === "string" ? config.url.trim() : "";
    if (!url) return unprocessable(c, "config.url is required.");

    const events = eventsFrom(body.events);
    if (!events) return unprocessable(c, "events contains an unsupported value.");

    const refusal = await deps.webhooks.validateUrl(url);
    if (refusal) return unprocessable(c, refusal);

    const existing = (await deps.store.groupWebhooks.list()).filter(
      (hook) => hook.group === group,
    );
    if (existing.length >= MAX_HOOKS) {
      return unprocessable(c, `A group may have at most ${MAX_HOOKS} webhooks.`);
    }

    const secret = typeof config?.secret === "string" ? config.secret : "";
    const secretCiphertext = secret ? await deps.webhooks.sealSecret(secret) : "";
    if (secret && secretCiphertext === undefined) {
      return apiError(c, 500, "KORREKT_SESSION_SECRET is not configured");
    }

    const at = deps.now();
    const hook: GroupWebhookRecord = {
      id: numericId(),
      group,
      url,
      events,
      active: body.active !== false,
      secretCiphertext: secretCiphertext ?? "",
      createdAt: at,
      updatedAt: at,
      version: 1,
    };
    await deps.store.groupWebhooks.put(hook, 0);
    await auditRequest(c, deps, {
      action: "webhook.create",
      claims,
      scope: group,
      target: `${group}:${hook.id}`,
      detail: { url, events },
    });
    return sendJson(c, hookJson(deps, hook), 201);
  });

  api.patch("/orgs/:org/hooks/:hook_id", async (c) => {
    const claims = c.get("claims");
    const group = (c.req.param("org") ?? "").toLowerCase();
    if (!(await canManage(c, group))) return apiError(c, 403, "Forbidden");
    const hook = await find(group, c.req.param("hook_id") ?? "");
    if (!hook) return apiError(c, 404, "Not Found");

    const body = readJson(await c.req.json().catch(() => undefined));
    if (!body) return unprocessable(c, "A JSON body is required.");
    const config =
      typeof body.config === "object" && body.config !== null
        ? (body.config as Record<string, unknown>)
        : undefined;

    const url = typeof config?.url === "string" ? config.url.trim() : hook.url;
    if (url !== hook.url) {
      const refusal = (await deps.webhooks?.validateUrl(url)) ?? undefined;
      if (refusal) return unprocessable(c, refusal);
    }

    const events = body.events === undefined ? hook.events : eventsFrom(body.events);
    if (!events) return unprocessable(c, "events contains an unsupported value.");

    let secretCiphertext = hook.secretCiphertext;
    if (typeof config?.secret === "string") {
      const sealed = config.secret ? await deps.webhooks?.sealSecret(config.secret) : "";
      if (sealed === undefined) return apiError(c, 500, "KORREKT_SESSION_SECRET is not configured");
      secretCiphertext = sealed ?? "";
    }

    const updated: GroupWebhookRecord = {
      ...hook,
      url,
      events,
      active: typeof body.active === "boolean" ? body.active : hook.active,
      secretCiphertext,
      updatedAt: deps.now(),
      version: hook.version + 1,
    };
    await deps.store.groupWebhooks.put(updated, hook.version);
    await auditRequest(c, deps, {
      action: "webhook.update",
      claims,
      scope: group,
      target: `${group}:${hook.id}`,
      detail: { url, events, active: updated.active },
    });
    return sendJson(c, hookJson(deps, updated));
  });

  api.delete("/orgs/:org/hooks/:hook_id", async (c) => {
    const claims = c.get("claims");
    const group = (c.req.param("org") ?? "").toLowerCase();
    if (!(await canManage(c, group))) return apiError(c, 403, "Forbidden");
    const hook = await find(group, c.req.param("hook_id") ?? "");
    if (!hook) return apiError(c, 404, "Not Found");

    await deps.store.groupWebhooks.delete(hook.id, hook.version);
    for (const delivery of await deps.store.groupWebhookDeliveries.list()) {
      if (delivery.webhookId === hook.id) {
        try {
          await deps.store.groupWebhookDeliveries.delete(delivery.id, delivery.version);
        } catch {
          // Already pruned.
        }
      }
    }
    await auditRequest(c, deps, {
      action: "webhook.delete",
      claims,
      scope: group,
      target: `${group}:${hook.id}`,
    });
    return c.body(null, 204);
  });

  /**
   * A ping is a delivery with a marker payload, so it exercises the same signing, the same
   * headers and the same delivery log as a real event. That is why it is worth pressing.
   */
  api.post("/orgs/:org/hooks/:hook_id/pings", async (c) => {
    const claims = c.get("claims");
    const group = (c.req.param("org") ?? "").toLowerCase();
    if (!(await canManage(c, group))) return apiError(c, 403, "Forbidden");
    if (!deps.webhooks) return apiError(c, 500, "Webhooks are not configured");

    const hook = await find(group, c.req.param("hook_id") ?? "");
    if (!hook) return apiError(c, 404, "Not Found");

    const repos = (await deps.store.repositories.list())
      .filter((meta) => meta.key.split("/")[0] === group)
      .map((meta) => meta.key);
    const sample = repos[0];
    if (!sample) {
      return unprocessable(c, "This group has no repository to build a payload from.");
    }

    const delivery = await deps.webhooks.deliver({
      repo: sample,
      group,
      webhook: hook as WebhookRecord,
      event: "ping",
      data: { zen: "Design for failure.", hook_id: Number(hook.id) },
    });
    await auditRequest(c, deps, {
      action: "webhook.update",
      claims,
      scope: group,
      target: `${group}:${hook.id}`,
      detail: { ping: delivery.status },
    });
    return sendJson(c, { id: delivery.id, status: delivery.ok ? "OK" : "failed" }, 201);
  });

  api.get("/orgs/:org/hooks/:hook_id/deliveries", async (c) => {
    const group = (c.req.param("org") ?? "").toLowerCase();
    if (!(await canManage(c, group))) return apiError(c, 403, "Forbidden");
    const hook = await find(group, c.req.param("hook_id") ?? "");
    if (!hook) return apiError(c, 404, "Not Found");

    const deliveries = (await deps.store.groupWebhookDeliveries.list())
      .filter((delivery) => delivery.webhookId === hook.id)
      .sort((left, right) => right.createdAt - left.createdAt);
    return sendJson(
      c,
      deliveries.map((delivery) => ({
        id: Number.parseInt(
          new Bun.CryptoHasher("sha256").update(delivery.id).digest("hex").slice(0, 8),
          16,
        ),
        guid: delivery.deliveryId ?? delivery.id,
        ...(delivery.attempt !== undefined ? { attempt: delivery.attempt } : {}),
        status: delivery.ok ? "OK" : "failed",
        status_code: delivery.status,
        event: delivery.event,
        action: delivery.action ?? null,
        duration: delivery.durationMs,
        created_at: isoDelivery(delivery.createdAt),
        request: { headers: { "content-type": "application/json" }, payload: delivery.requestBody },
        response: {
          status: delivery.status === 0 ? "no response" : String(delivery.status),
          headers: {},
          payload: delivery.responseBody,
        },
        ...(delivery.error ? { error: delivery.error } : {}),
      })),
    );
  });
}
