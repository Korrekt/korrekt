import type { Hono } from "hono";

import { filterInSql } from "../../../store/sql-collection";
import type { PullRecord } from "../../../store/types";
import {
  loadRepo,
  newJsonCache,
  paginate,
  pagination,
  sendJson,
  setLink,
  type ApiDeps,
  type ApiEnv,
  type JsonCache,
} from "../helpers";
import { pullJson } from "./json";
import { pullListQuery, selectPulls } from "./list";

export function registerPullListRoutes(api: Hono<ApiEnv>, deps: ApiDeps): void {
  api.get("/repos/:owner/:repo/pulls", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;

    const repo = deps.store.repo(loaded.key);
    const pulls = repo.pulls;
    const query = pullListQuery(c.req.query());
    const page = pagination(c);

    const render = async (items: PullRecord[]) => {
      // One cache for the page: labels and people repeat across rows, and every read is a
      // strong query the store answers one at a time (JsonCache).
      const cache = newJsonCache();
      return sendJson(
        c,
        await Promise.all(items.map((pull) => pullJson(deps, loaded.key, pull, repo, { cache }))),
      );
    };

    // Page and total from the store when SQL means exactly what the scan means; otherwise
    // the scan answers, as it always did (performance.md).
    if (query.expressible && filterInSql(query.filter) && pulls.listPage && pulls.count) {
      const [items, total] = await Promise.all([
        pulls.listPage({
          limit: page.perPage,
          offset: (page.page - 1) * page.perPage,
          filter: query.filter,
          order: query.order,
        }),
        pulls.count(query.filter),
      ]);
      setLink(c, total, page);
      return render(items);
    }

    const items = selectPulls(await pulls.list(), query);
    setLink(c, items.length, page);
    return render(paginate(items, page));
  });
}
