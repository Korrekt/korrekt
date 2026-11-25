import type { Hono } from "hono";

import type { WebhookRecord } from "../../../store/types";
import {
  apiError,
  auditRequest,
  loadRepo,
  paginate,
  pagination,
  sendJson,
  setLink,
  unprocessable,
  type ApiDeps,
  type ApiEnv,
} from "../helpers";
import { MAX_HOOKS, eventsFrom, hookFromParam, hookJson, readJson } from "./shared";

export function registerRepoSettingsHooks(api: Hono<ApiEnv>, deps: ApiDeps): void {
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
    const url = typeof config?.url === "string" ? config.url.trim() : current.url;
    if (!url) return unprocessable(c, "config.url is required.");
    const refusal = await deps.webhooks.validateUrl(url);
    if (refusal) return unprocessable(c, refusal);

    const events = body.events === undefined ? current.events : eventsFrom(body.events);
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
}
