import type { Hono } from "hono";

import {
  accessOf,
  loadRepo,
  paginate,
  pagination,
  sendJson,
  setLink,
  userJson,
  type ApiDeps,
  type ApiEnv,
} from "../helpers";
import { issueOrPullJson } from "./json";
import { numberParam, onIssueOrPull, readJson } from "./shared";
import { stringList } from "./string-list";

export function registerAssigneeRoutes(api: Hono<ApiEnv>, deps: ApiDeps): void {
  // ── assignees ───────────────────────────────────────────────────────────
  api.get("/repos/:owner/:repo/assignees", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;
    const repo = deps.store.repo(loaded.key);
    const logins = new Set<string>();
    for (const issue of await repo.issues.list()) {
      logins.add(issue.author.login);
      for (const login of issue.assignees) logins.add(login);
    }
    const page = pagination(c);
    const items = [...logins].sort();
    setLink(c, items.length, page);
    return sendJson(
      c,
      await Promise.all(paginate(items, page).map((login) => userJson(deps, login))),
    );
  });

  api.post("/repos/:owner/:repo/issues/:number/assignees", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;
    const number = numberParam(c);
    if (!number) return c.json({ message: "Not Found" }, 404);
    const body = await readJson(c);
    const assignees = body ? stringList(body.assignees) : [];
    const repo = deps.store.repo(loaded.key);
    const updated = await onIssueOrPull(repo, number, {
      issue: (issue) => ({
        ...issue,
        assignees: [...new Set([...issue.assignees, ...assignees])],
        updatedAt: deps.now(),
      }),
      pull: (pull) => ({
        ...pull,
        assignees: [...new Set([...(pull.assignees ?? []), ...assignees])],
        updatedAt: deps.now(),
      }),
    });
    if (!updated) return c.json({ message: "Not Found" }, 404);
    return sendJson(c, await issueOrPullJson(deps, loaded.key, updated, repo, await accessOf(c)));
  });

  api.delete("/repos/:owner/:repo/issues/:number/assignees", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;
    const number = numberParam(c);
    if (!number) return c.json({ message: "Not Found" }, 404);
    const body = await readJson(c);
    const remove = body ? stringList(body.assignees) : [];
    const repo = deps.store.repo(loaded.key);
    const kept = (assignees: string[]) => assignees.filter((login) => !remove.includes(login));
    const updated = await onIssueOrPull(repo, number, {
      issue: (issue) => ({ ...issue, assignees: kept(issue.assignees), updatedAt: deps.now() }),
      pull: (pull) => ({ ...pull, assignees: kept(pull.assignees ?? []), updatedAt: deps.now() }),
    });
    if (!updated) return c.json({ message: "Not Found" }, 404);
    return sendJson(c, await issueOrPullJson(deps, loaded.key, updated, repo, await accessOf(c)));
  });
}
