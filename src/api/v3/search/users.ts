import type { Hono } from "hono";

import {
  accessOf,
  canRead,
  paginate,
  pagination,
  sendJson,
  setLink,
  userJson,
  type ApiDeps,
  type ApiEnv,
} from "../helpers";

export function registerUserSearch(api: Hono<ApiEnv>, deps: ApiDeps): void {
  api.get("/search/users", async (c) => {
    const raw = (c.req.query("q") ?? "").toLowerCase();
    const logins = new Set<string>();

    for (const key of deps.registry.keys()) {
      const meta = await deps.store.repositories.get(key);
      if (!meta || !canRead(await accessOf(c), key, meta)) continue;
      const repo = deps.store.repo(key);
      for (const issue of await repo.issues.list()) {
        logins.add(issue.author.login);
        for (const login of issue.assignees) logins.add(login);
      }
      for (const pull of await repo.pulls.list()) logins.add(pull.author.login);
    }

    const items = await Promise.all(
      [...logins]
        .filter((login) => login.toLowerCase().includes(raw))
        .sort()
        .map((login) => userJson(deps, login)),
    );
    const page = pagination(c);
    setLink(c, items.length, page);
    return sendJson(c, {
      total_count: items.length,
      incomplete_results: false,
      items: paginate(items, page),
    });
  });

  // Topics are not modelled; the route exists so a client asking lists nothing instead
  // of failing. Code search is implemented above and must not be stubbed here.
  api.get("/search/topics", (c) =>
    sendJson(c, { total_count: 0, incomplete_results: false, items: [] }),
  );
}
