import type { Hono } from "hono";

import { auditRequest, loadRepo, type ApiContext, type ApiDeps, type ApiEnv } from "../helpers";
import { findIssueByKey, numberParam } from "./shared";

export function registerIssueLockRoutes(api: Hono<ApiEnv>, deps: ApiDeps): void {
  const lock = (locked: boolean) => async (c: ApiContext) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;

    const number = numberParam(c);
    if (!number) return c.json({ message: "Not Found" }, 404);
    const repo = deps.store.repo(loaded.key);

    const issue = await findIssueByKey(repo, String(number));
    if (issue) {
      await repo.issues.put(
        { ...issue, locked, version: issue.version + 1, updatedAt: deps.now() },
        issue.version,
      );
    } else {
      // A pull request locked through the issue route, exactly as GitHub does it.
      const pull = (await repo.pulls.list()).find((entry) => entry.number === number);
      if (!pull) return c.json({ message: "Not Found" }, 404);
      await repo.pulls.put(
        { ...pull, locked, version: pull.version + 1, updatedAt: deps.now() },
        pull.version,
      );
    }

    await auditRequest(c, deps, {
      action: "issue.lock",
      claims: loaded.claims,
      scope: loaded.key,
      target: `${loaded.key}#${number}`,
      detail: { locked },
    });
    return c.body(null, 204);
  };

  api.put("/repos/:owner/:repo/issues/:number/lock", lock(true));
  api.delete("/repos/:owner/:repo/issues/:number/lock", lock(false));
}
