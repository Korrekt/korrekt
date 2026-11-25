import type { Hono } from "hono";

import { blockedBetween, blockView } from "./blocks";
import {
  accessOf,
  apiError,
  apiUrl,
  auditRequest,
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
    return typeof value === "object" && value !== null ? (value as Record<string, any>) : undefined;
  } catch {
    return undefined;
  }
}

export function registerSocialRoutes(api: Hono<ApiEnv>, deps: ApiDeps): void {
  api.get("/user/starred", async (c) => {
    const claims = c.get("claims");
    const items: Array<Record<string, unknown>> = [];

    for (const key of deps.registry.keys()) {
      if (!(await deps.store.repo(key).stars.has(claims.login))) continue;
      let repo;
      try {
        repo = await deps.enroute.getRepository(key);
      } catch {
        continue;
      }
      const meta = await metaFor(deps, key, repo, claims);
      if (!canRead(await accessOf(c), key, meta)) continue;
      items.push(await repositoryJson(deps, meta, repo, claims));
    }

    const page = pagination(c);
    setLink(c, items.length, page);
    return sendJson(c, paginate(items, page));
  });

  api.get("/user/subscriptions", async (c) => {
    const claims = c.get("claims");
    const items: Array<Record<string, unknown>> = [];

    for (const key of deps.registry.keys()) {
      if (!(await deps.store.repo(key).watches.has(claims.login))) continue;
      let repo;
      try {
        repo = await deps.enroute.getRepository(key);
      } catch {
        continue;
      }
      const meta = await metaFor(deps, key, repo, claims);
      if (!canRead(await accessOf(c), key, meta)) continue;
      items.push(await repositoryJson(deps, meta, repo, claims));
    }

    const page = pagination(c);
    setLink(c, items.length, page);
    return sendJson(c, paginate(items, page));
  });

  api.get("/user/starred/:owner/:repo", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;
    const starred = await deps.store.repo(loaded.key).stars.has(loaded.claims.login);
    return starred ? c.body(null, 204) : c.json({ message: "Not Found" }, 404);
  });

  api.put("/user/starred/:owner/:repo", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;
    const stars = deps.store.repo(loaded.key).stars;
    if (!(await stars.has(loaded.claims.login))) {
      await stars.put(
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
    const star = await stars.get(loaded.claims.login);
    if (star) await stars.delete(star.id, star.version);
    return c.body(null, 204);
  });

  // ── follows ─────────────────────────────────────────────────────────────
  // A follow edge is `<follower>-><followee>`, so a repeat follow is idempotent and an
  // unfollow that finds nothing is still a success — both of which `gh` expects.

  const selfOrLogin = (c: ApiContext) => c.req.param("login") ?? c.get("claims").login;

  api.get("/users/:login/followers", async (c) => {
    const login = (c.req.param("login") ?? "").toLowerCase();
    const followers = (await deps.store.follows.list())
      .filter((edge) => edge.followee === login)
      .map((edge) => edge.follower)
      .sort();
    return sendJson(
      c,
      await Promise.all(followers.map((follower) => userJson(deps, follower, c.get("claims")))),
    );
  });

  api.get("/users/:login/following", async (c) => {
    const login = (c.req.param("login") ?? "").toLowerCase();
    const following = (await deps.store.follows.list())
      .filter((edge) => edge.follower === login)
      .map((edge) => edge.followee)
      .sort();
    return sendJson(
      c,
      await Promise.all(following.map((followee) => userJson(deps, followee, c.get("claims")))),
    );
  });

  api.get("/user/following/:login", async (c) => {
    const claims = c.get("claims");
    if (!claims.login) return apiError(c, 401, "Requires authentication");
    const target = (c.req.param("login") ?? "").toLowerCase();
    const id = `${claims.login}->${target}`;
    return (await deps.store.follows.has(id))
      ? c.body(null, 204)
      : c.json({ message: "Not Found" }, 404);
  });

  const follow = (following: boolean) => async (c: ApiContext) => {
    const claims = c.get("claims");
    if (!claims.login) return apiError(c, 401, "Requires authentication");
    const target = (c.req.param("login") ?? "").toLowerCase();
    if (!/^[a-z0-9][a-z0-9-]{0,38}$/i.test(target)) {
      return apiError(c, 422, "That is not a user handle.");
    }
    if (target === claims.login) return apiError(c, 422, "You cannot follow yourself.");

    // 0087: a block refuses a follow in both directions, whoever asks. The block is not
    // announced — the refusal reads the same as any other refusal — so it stays one-sided
    // knowledge, which is the whole point of it.
    const view = await blockView(deps.store, claims.login);
    if (blockedBetween(view, target)) {
      return apiError(c, 403, "Forbidden");
    }

    const id = `${claims.login}->${target}`;
    if (following) {
      if (!(await deps.store.follows.has(id))) {
        await deps.store.follows.put(
          { id, version: 1, follower: claims.login, followee: target, createdAt: deps.now() },
          0,
        );
      }
    } else {
      const existing = await deps.store.follows.get(id);
      if (existing) await deps.store.follows.delete(existing.id, existing.version);
    }

    await auditRequest(c, deps, {
      action: "user.follow",
      claims,
      target,
      detail: { following },
    });
    return c.body(null, 204);
  };

  api.put("/user/following/:login", follow(true));
  api.delete("/user/following/:login", follow(false));

  /** The signed-in person's own list, which is what the profile page's "Following" links to. */
  api.get("/user/following", async (c) => {
    const claims = c.get("claims");
    if (!claims.login) return apiError(c, 401, "Requires authentication");
    const following = (await deps.store.follows.list())
      .filter((edge) => edge.follower === claims.login)
      .map((edge) => edge.followee)
      .sort();
    return sendJson(
      c,
      await Promise.all(following.map((followee) => userJson(deps, followee, claims))),
    );
  });

  api.get("/repos/:owner/:repo/stargazers", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;
    const stars = await deps.store.repo(loaded.key).stars.list();
    const page = pagination(c);
    setLink(c, stars.length, page);
    return sendJson(
      c,
      await Promise.all(paginate(stars, page).map((star) => userJson(deps, star.login))),
    );
  });

  api.get("/repos/:owner/:repo/subscribers", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;
    const watches = await deps.store.repo(loaded.key).watches.list();
    const page = pagination(c);
    setLink(c, watches.length, page);
    return sendJson(
      c,
      await Promise.all(paginate(watches, page).map((watch) => userJson(deps, watch.login))),
    );
  });

  api.get("/repos/:owner/:repo/subscription", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;
    const watch = await deps.store.repo(loaded.key).watches.get(loaded.claims.login);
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
    const existing = await watches.get(loaded.claims.login);

    if (body?.ignored === true || body?.subscribed === false) {
      if (existing) await watches.delete(existing.id, existing.version);
    } else if (!existing) {
      await watches.put(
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
    const existing = await watches.get(loaded.claims.login);
    if (existing) await watches.delete(existing.id, existing.version);
    return c.body(null, 204);
  });
}
