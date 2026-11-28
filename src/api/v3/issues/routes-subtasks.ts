import type { Hono } from "hono";

import { accessOf, loadRepo, sendJson, unprocessable, type ApiDeps, type ApiEnv } from "../helpers";

import { dateJson } from "./fields";
import { childrenOf, removeSubtask } from "./parents";
import { relationEnds, repositoryKey } from "./relation-ends";
import { numberParam } from "./shared";

/**
 * One issue's direct subtasks (0093, 0110).
 *
 * Not a GitHub endpoint: GitHub has no subtask relation, so there is no shape to copy. The
 * answer is the children themselves — number, title, state, priority and due date — read
 * from the relation rows and then from the children they name, so a repository with a
 * thousand issues costs one row per subtask rather than a pass over every issue. A child
 * may live in another repository, and a child this caller may not read is not drawn.
 */
export function registerSubtaskRoutes(api: Hono<ApiEnv>, deps: ApiDeps): void {
  api.get("/repos/:owner/:repo/issues/:number/subtasks", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;

    const number = numberParam(c);
    if (!number) return c.json({ message: "Not Found" }, 404);
    const repo = deps.store.repo(loaded.key);
    if (!(await repo.issues.get(String(number)))) return c.json({ message: "Not Found" }, 404);

    const view = relationEnds(deps, await accessOf(c));
    const children = await childrenOf(deps.store, { scope: loaded.key, number });
    const rows = await Promise.all(
      children.map(async (child) => {
        // A relation row that names an issue that is gone, or one in a repository this
        // caller cannot read, is not drawn: the same rule the dependency lists follow
        // (0110). The row is left alone; a row whose end does not resolve is not a relation.
        const drawn = await view.draw(child);
        if (!drawn) return undefined;
        const record = await view.issue(child.scope, child.number);
        if (!record) return undefined;
        return {
          ...drawn,
          priority: record.priority ?? null,
          due_on: dateJson(record.dueOn),
        };
      }),
    );

    return sendJson(
      c,
      rows.filter((row) => row !== undefined),
    );
  });

  /**
   * Detach a child from this parent, from the parent's side (0110).
   *
   * The child's pane removes the relation by patching its own `parent`; this is the remove
   * beside the parent's subtask list, and it needs write only on the repository the parent
   * lives in. `?repo=owner/name` names a child in another repository.
   */
  api.delete("/repos/:owner/:repo/issues/:number/subtasks/:child", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;

    const number = numberParam(c);
    const child = numberParam(c, "child");
    if (!number || !child) return c.json({ message: "Not Found" }, 404);
    if (!(await deps.store.repo(loaded.key).issues.get(String(number)))) {
      return c.json({ message: "Not Found" }, 404);
    }
    const named = c.req.query("repo");
    let scope = loaded.key;
    if (named !== undefined) {
      const key = repositoryKey(named);
      if (!key) return unprocessable(c, 'repo must name a repository as "owner/name".');
      scope = key;
    }

    const removed = await removeSubtask(
      c,
      deps,
      { scope: loaded.key, number },
      { scope, number: child },
    );
    if (!removed) return c.json({ message: "Not Found" }, 404);
    return c.body(null, 204);
  });
}
