import type { Hono } from "hono";

import type { GroupWebhookRecord } from "../../../store/types";
import {
  apiError,
  auditRequest,
  pagination,
  paginate,
  sendJson,
  setLink,
  unprocessable,
  type ApiDeps,
  type ApiEnv,
} from "../helpers";
import {
  MAX_HOOKS,
  canManage,
  eventsFrom,
  findHook,
  hookJson,
  numericId,
  readJson,
} from "./shared";

export function registerOrgHookSettings(api: Hono<ApiEnv>, deps: ApiDeps): void {
  api.get("/orgs/:org/hooks", async (c) => {
    const group = (c.req.param("org") ?? "").toLowerCase();
    if (!(await canManage(c, group))) return apiError(c, 403, "Forbidden");

    const hooks = (await deps.store.groupWebhooks.list())
      .filter((hook) => hook.group === group)
      .sort((left, right) => Number(right.id) - Number(left.id));
    const page = pagination(c);
    setLink(c, hooks.length, page);
    return sendJson(
      c,
      paginate(hooks, page).map((hook) => hookJson(deps, hook)),
    );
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

    const existing = (await deps.store.groupWebhooks.list()).filter((hook) => hook.group === group);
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
    const hook = await findHook(deps, group, c.req.param("hook_id") ?? "");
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
    const hook = await findHook(deps, group, c.req.param("hook_id") ?? "");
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
}
