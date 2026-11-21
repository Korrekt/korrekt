import type { Hono } from "hono";

import type {
  WebhookDeliveryRecord,
  WebhookRecord,
} from "../../store/types";
import {
  actorFromClaims,
  apiError,
  auditRequest,
  apiUrl,
  iso,
  isoDelivery,
  loadRepo,
  paginate,
  pagination,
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

function hookJson(deps: ApiDeps, key: string, hook: WebhookRecord) {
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

function deliveryJson(deps: ApiDeps, key: string, delivery: WebhookDeliveryRecord) {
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

async function hookFromParam(
  deps: ApiDeps,
  key: string,
  id: string,
): Promise<WebhookRecord | undefined> {
  if (!deps.webhooks) return undefined;
  return (await deps.store.repo(key).webhooks.list()).find((hook) => hook.id === id);
}

async function readJson(c: ApiContext): Promise<Record<string, unknown> | undefined> {
  try {
    const value = (await c.req.json()) as unknown;
    return typeof value === "object" && value !== null
      ? (value as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

function eventsFrom(value: unknown): string[] | undefined {
  if (value === undefined) return ["push"];
  if (!Array.isArray(value) || value.length === 0) return undefined;
  const events = value.filter((entry): entry is string => typeof entry === "string");
  if (events.length !== value.length) return undefined;
  if (events.some((event) => !SUPPORTED_EVENTS.has(event))) return undefined;
  return [...new Set(events)];
}

export function registerHookRoutes(api: Hono<ApiEnv>, deps: ApiDeps): void {
  api.get("/repos/:owner/:repo/hooks", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;

    const hooks = await deps.store.repo(loaded.key).webhooks.list();
    const page = pagination(c);
    setLink(c, hooks.length, page);
    return sendJson(
      c,
      paginate(hooks, page).map((hook) => hookJson(deps, loaded.key, hook)),
    );
  });

  api.post("/repos/:owner/:repo/hooks", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;
    if (!deps.webhooks) return apiError(c, 500, "Webhooks are not configured");

    const body = await readJson(c);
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

    const scope = deps.store.repo(loaded.key);
    if ((await scope.webhooks.list()).length >= MAX_HOOKS) {
      return unprocessable(c, `A repository may have at most ${MAX_HOOKS} webhooks.`);
    }

    const secret = typeof config?.secret === "string" ? config.secret : "";
    const secretCiphertext = secret ? await deps.webhooks.sealSecret(secret) : "";
    if (secret && secretCiphertext === undefined) {
      return apiError(c, 500, "KORREKT_SESSION_SECRET is not configured");
    }

    const at = deps.now();
    const hook: WebhookRecord = {
      id: String(
        Number.parseInt(
          new Bun.CryptoHasher("sha256").update(crypto.randomUUID()).digest("hex").slice(0, 8),
          16,
        ) % 2_000_000_000,
      ),
      url,
      events,
      active: body.active !== false,
      secretCiphertext: secretCiphertext ?? "",
      createdAt: at,
      updatedAt: at,
      version: 1,
    };
    try {
      await scope.webhooks.put(hook, 0);
    } catch {
      return apiError(c, 422, "A webhook with that id already exists; try again.");
    }
    await auditRequest(c, deps, {
      action: "webhook.create",
      claims: loaded.claims,
      scope: loaded.key,
      target: `${loaded.key}#hook-${hook.id}`,
      detail: { events: events.length, active: hook.active },
    });
    return sendJson(c, hookJson(deps, loaded.key, hook), 201);
  });

  api.get("/repos/:owner/:repo/hooks/:hook_id", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;
    const hook = await hookFromParam(deps, loaded.key, c.req.param("hook_id"));
    if (!hook) return apiError(c, 404, "Not Found");
    return sendJson(c, hookJson(deps, loaded.key, hook));
  });

  api.patch("/repos/:owner/:repo/hooks/:hook_id", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;
    if (!deps.webhooks) return apiError(c, 500, "Webhooks are not configured");

    const current = await hookFromParam(deps, loaded.key, c.req.param("hook_id"));
    if (!current) return apiError(c, 404, "Not Found");

    const body = await readJson(c);
    if (!body) return unprocessable(c, "A JSON body is required.");

    const config =
      typeof body.config === "object" && body.config !== null
        ? (body.config as Record<string, unknown>)
        : undefined;
    const url =
      typeof config?.url === "string" ? config.url.trim() : current.url;
    if (!url) return unprocessable(c, "config.url is required.");
    const refusal = await deps.webhooks.validateUrl(url);
    if (refusal) return unprocessable(c, refusal);

    const events =
      body.events === undefined ? current.events : eventsFrom(body.events);
    if (!events) return unprocessable(c, "events contains an unsupported value.");

    let secretCiphertext = current.secretCiphertext;
    if (typeof config?.secret === "string") {
      if (config.secret === "") {
        secretCiphertext = "";
      } else {
        const sealed = await deps.webhooks.sealSecret(config.secret);
        if (sealed === undefined) {
          return apiError(c, 500, "KORREKT_SESSION_SECRET is not configured");
        }
        secretCiphertext = sealed;
      }
    }

    const updated: WebhookRecord = {
      ...current,
      url,
      events,
      active: body.active === undefined ? current.active : body.active !== false,
      secretCiphertext,
      updatedAt: deps.now(),
      version: current.version + 1,
    };
    await deps.store.repo(loaded.key).webhooks.put(updated, current.version);
    await auditRequest(c, deps, {
      action: "webhook.update",
      claims: loaded.claims,
      scope: loaded.key,
      target: `${loaded.key}#hook-${updated.id}`,
      detail: { events: events.length, active: updated.active },
    });
    return sendJson(c, hookJson(deps, loaded.key, updated));
  });

  api.delete("/repos/:owner/:repo/hooks/:hook_id", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;
    const current = await hookFromParam(deps, loaded.key, c.req.param("hook_id"));
    if (!current) return apiError(c, 404, "Not Found");
    await deps.store.repo(loaded.key).webhooks.delete(current.id, current.version);
    await auditRequest(c, deps, {
      action: "webhook.delete",
      claims: loaded.claims,
      scope: loaded.key,
      target: `${loaded.key}#hook-${current.id}`,
    });
    return c.body(null, 204);
  });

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

    const deliveries = (
      await deps.store.repo(loaded.key).webhookDeliveries.list()
    )
      .filter((delivery) => delivery.webhookId === hook.id)
      .sort((a, b) => b.createdAt - a.createdAt);
    const page = pagination(c);
    setLink(c, deliveries.length, page);
    return sendJson(
      c,
      paginate(deliveries, page).map((delivery) =>
        deliveryJson(deps, loaded.key, delivery),
      ),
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

  api.post(
    "/repos/:owner/:repo/hooks/:hook_id/deliveries/:delivery_id/attempts",
    async (c) => {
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
    },
  );
}
