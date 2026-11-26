import type { Hono } from "hono";

import { loadRepo, sendJson, type ApiDeps, type ApiEnv } from "../helpers";

import { dateJson } from "./fields";
import { numberParam } from "./shared";
import { childrenOf } from "./parents";

/**
 * One issue's direct subtasks (0093).
 *
 * Not a GitHub endpoint: GitHub has no subtask relation, so there is no shape to copy. The
 * answer is the children themselves — number, title, state, priority and due date — read
 * from the relation rows and then from the children they name, so a repository with a
 * thousand issues costs one row per subtask rather than a pass over every issue.
 */
export function registerSubtaskRoutes(api: Hono<ApiEnv>, deps: ApiDeps): void {
  api.get("/repos/:owner/:repo/issues/:number/subtasks", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;

    const number = numberParam(c);
    if (!number) return c.json({ message: "Not Found" }, 404);
    const repo = deps.store.repo(loaded.key);
    if (!(await repo.issues.get(String(number)))) return c.json({ message: "Not Found" }, 404);

    const children = await childrenOf(repo, number);
    const records = await repo.issues.listByIds(children.map(String));
    const byNumber = new Map(records.map((record) => [record.number, record]));

    return sendJson(
      c,
      children.flatMap((child) => {
        const record = byNumber.get(child);
        // A relation row that names an issue that is gone is not drawn: the same rule the
        // dependency lists follow (0082), and the row goes when the child is edited.
        return record
          ? [
              {
                number: record.number,
                title: record.title,
                state: record.state,
                priority: record.priority ?? null,
                due_on: dateJson(record.dueOn),
              },
            ]
          : [];
      }),
    );
  });
}
