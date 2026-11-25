import type { Hono } from "hono";

import {
  actorFromClaims,
  apiError,
  auditRequest,
  loadRepo,
  paginate,
  pagination,
  sendJson,
  setLink,
  type ApiDeps,
  type ApiEnv,
} from "../helpers";
import { deliveryJson, hookFromParam, hookJson } from "./shared";

export function registerRepoHookDeliveries(api: Hono<ApiEnv>, deps: ApiDeps): void {
  api.post("/repos/:owner/:repo/hooks/:hook_id/pings", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;
    if (!deps.webhooks) return apiError(c, 500, "Webhooks are not configured");
    const hook = await hookFromParam(deps, loaded.key, c.req.param("hook_id"));
    if (!hook) return apiError(c, 404, "Not Found");

    const delivery = await deps.webhooks.deliver({
      repo: loaded.key,
      webhook: hook,
      event: "ping",
      actor: actorFromClaims(loaded.claims, deps.publicUrl),
      data: {
        zen: "Keep it logically awesome.",
        hook_id: Number(hook.id),
        hook: hookJson(deps, loaded.key, hook),
      },
    });
    return sendJson(c, deliveryJson(deps, loaded.key, delivery), 202);
  });

  api.post("/repos/:owner/:repo/hooks/:hook_id/test", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;
    return sendJson(c, { ok: true });
  });

  api.get("/repos/:owner/:repo/hooks/:hook_id/deliveries", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;
    const hook = await hookFromParam(deps, loaded.key, c.req.param("hook_id"));
    if (!hook) return apiError(c, 404, "Not Found");

    const deliveries = (await deps.store.repo(loaded.key).webhookDeliveries.list())
      .filter((delivery) => delivery.webhookId === hook.id)
      .sort((a, b) => b.createdAt - a.createdAt);
    const page = pagination(c);
    setLink(c, deliveries.length, page);
    return sendJson(
      c,
      paginate(deliveries, page).map((delivery) => deliveryJson(deps, loaded.key, delivery)),
    );
  });

  api.get("/repos/:owner/:repo/hooks/:hook_id/deliveries/:delivery_id", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;
    const hook = await hookFromParam(deps, loaded.key, c.req.param("hook_id"));
    if (!hook) return apiError(c, 404, "Not Found");
    const delivery = await deps.store
      .repo(loaded.key)
      .webhookDeliveries.get(c.req.param("delivery_id"));
    if (!delivery || delivery.webhookId !== hook.id) return apiError(c, 404, "Not Found");
    return sendJson(c, deliveryJson(deps, loaded.key, delivery));
  });

  api.post("/repos/:owner/:repo/hooks/:hook_id/deliveries/:delivery_id/attempts", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;
    if (!deps.webhooks) return apiError(c, 500, "Webhooks are not configured");
    const hook = await hookFromParam(deps, loaded.key, c.req.param("hook_id"));
    if (!hook) return apiError(c, 404, "Not Found");
    const original = await deps.store
      .repo(loaded.key)
      .webhookDeliveries.get(c.req.param("delivery_id"));
    if (!original || original.webhookId !== hook.id) return apiError(c, 404, "Not Found");

    const delivery = await deps.webhooks.deliver({
      repo: loaded.key,
      webhook: hook,
      event: original.event,
      ...(original.action ? { action: original.action } : {}),
      rawBody: original.requestBody,
      redeliveryOf: original.id,
    });
    await auditRequest(c, deps, {
      action: "webhook.redeliver",
      claims: loaded.claims,
      scope: loaded.key,
      target: `${loaded.key}#hook-${hook.id}`,
      detail: { event: original.event, delivery: delivery.id },
    });
    return sendJson(c, deliveryJson(deps, loaded.key, delivery), 202);
  });
}
