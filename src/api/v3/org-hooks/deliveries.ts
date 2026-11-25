import type { Hono } from "hono";

import type { WebhookRecord } from "../../../store/types";
import {
  apiError,
  auditRequest,
  isoDelivery,
  sendJson,
  unprocessable,
  type ApiDeps,
  type ApiEnv,
} from "../helpers";
import { canManage, findHook } from "./shared";

export function registerOrgHookDeliveries(api: Hono<ApiEnv>, deps: ApiDeps): void {
  /**
   * A ping is a delivery with a marker payload, so it exercises the same signing, the same
   * headers and the same delivery log as a real event. That is why it is worth pressing.
   */
  api.post("/orgs/:org/hooks/:hook_id/pings", async (c) => {
    const claims = c.get("claims");
    const group = (c.req.param("org") ?? "").toLowerCase();
    if (!(await canManage(c, group))) return apiError(c, 403, "Forbidden");
    if (!deps.webhooks) return apiError(c, 500, "Webhooks are not configured");

    const hook = await findHook(deps, group, c.req.param("hook_id") ?? "");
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
    const hook = await findHook(deps, group, c.req.param("hook_id") ?? "");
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
