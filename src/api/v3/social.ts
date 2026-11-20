import type { Hono } from "hono";

import {
  accessOf,
  apiUrl,
  canRead,
  iso,
  loadRepo,
  metaFor,
  paginate,
  pagination,
  repositoryJson,
  sendJson,
  setLink,
  userJson,
  type ApiDeps,
  type ApiEnv,
  type ApiContext,
} from "./helpers";

async function readJson(c: ApiContext): Promise<Record<string, any> | undefined> {
  try {
    const value = (await c.req.json()) as unknown;
    return typeof value === "object" && value !== null
      ? (value as Record<string, any>)
      : undefined;
  } catch {
    return undefined;
  }
}

export function registerSocialRoutes(api: Hono<ApiEnv>, deps: ApiDeps): void {
  api.get("/user/starred", async (c) => {
    const claims = c.get("claims");
    const items: Array<Record<string, unknown>> = [];

    for (const key of deps.registry.keys()) {
      if (!deps.store.repo(key).stars.has(claims.login)) continue;
      let repo;
      try {
        repo = await deps.enroute.getRepository(key);
      } catch {
        continue;
      }
      const meta = metaFor(deps, key, repo, claims);
      if (!canRead(accessOf(c), key, meta)) continue;
      items.push(repositoryJson(deps, meta, repo, claims));
    }

    const page = pagination(c);
    setLink(c, items.length, page);
    return sendJson(c, paginate(items, page));
  });

  api.get("/user/subscriptions", async (c) => {
    const claims = c.get("claims");
    const items: Array<Record<string, unknown>> = [];

    for (const key of deps.registry.keys()) {
      if (!deps.store.repo(key).watches.has(claims.login)) continue;
      let repo;
      try {
        repo = await deps.enroute.getRepository(key);
      } catch {
        continue;
      }
      const meta = metaFor(deps, key, repo, claims);
      if (!canRead(accessOf(c), key, meta)) continue;
      items.push(repositoryJson(deps, meta, repo, claims));
    }

    const page = pagination(c);
    setLink(c, items.length, page);
    return sendJson(c, paginate(items, page));
  });

  api.get("/user/starred/:owner/:repo", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;
    const starred = deps.store.repo(loaded.key).stars.has(loaded.claims.login);
    return starred ? c.body(null, 204) : c.json({ message: "Not Found" }, 404);
  });

  api.put("/user/starred/:owner/:repo", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;
    const stars = deps.store.repo(loaded.key).stars;
    if (!stars.has(loaded.claims.login)) {
      stars.put(
        { id: loaded.claims.login, version: 1, login: loaded.claims.login, createdAt: deps.now() },
        0,
      );
    }
    return c.body(null, 204);
  });

  api.delete("/user/starred/:owner/:repo", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;
    const stars = deps.store.repo(loaded.key).stars;
    const star = stars.get(loaded.claims.login);
    if (star) stars.delete(star.id, star.version);
    return c.body(null, 204);
  });

  api.get("/repos/:owner/:repo/stargazers", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;
    const stars = deps.store.repo(loaded.key).stars.list();
    const page = pagination(c);
    setLink(c, stars.length, page);
    return sendJson(
      c,
      paginate(stars, page).map((star) => userJson(deps, star.login)),
    );
  });

  api.get("/repos/:owner/:repo/subscribers", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;
    const watches = deps.store.repo(loaded.key).watches.list();
    const page = pagination(c);
    setLink(c, watches.length, page);
    return sendJson(
      c,
      paginate(watches, page).map((watch) => userJson(deps, watch.login)),
    );
  });

  api.get("/repos/:owner/:repo/subscription", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;
    const watch = deps.store.repo(loaded.key).watches.get(loaded.claims.login);
    return sendJson(c, {
      subscribed: watch !== undefined,
      ignored: false,
      reason: null,
      created_at: watch ? iso(watch.createdAt) : null,
      url: apiUrl(deps, `/repos/${loaded.key}/subscription`),
      repository_url: apiUrl(deps, `/repos/${loaded.key}`),
    });
  });

  api.put("/repos/:owner/:repo/subscription", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;
    const body = await readJson(c);
    const watches = deps.store.repo(loaded.key).watches;
    const existing = watches.get(loaded.claims.login);

    if (body?.ignored === true || body?.subscribed === false) {
      if (existing) watches.delete(existing.id, existing.version);
    } else if (!existing) {
      watches.put(
        {
          id: loaded.claims.login,
          version: 1,
          login: loaded.claims.login,
          createdAt: deps.now(),
        },
        0,
      );
    }

    return sendJson(c, {
      subscribed: body?.ignored !== true && body?.subscribed !== false,
      ignored: body?.ignored === true,
      reason: null,
      created_at: iso(deps.now()),
      url: apiUrl(deps, `/repos/${loaded.key}/subscription`),
      repository_url: apiUrl(deps, `/repos/${loaded.key}`),
    });
  });

  api.delete("/repos/:owner/:repo/subscription", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;
    const watches = deps.store.repo(loaded.key).watches;
    const existing = watches.get(loaded.claims.login);
    if (existing) watches.delete(existing.id, existing.version);
    return c.body(null, 204);
  });
}
