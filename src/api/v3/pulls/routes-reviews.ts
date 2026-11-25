import type { Hono } from "hono";

import { loadRepo, sendJson, type ApiDeps, type ApiEnv } from "../helpers";
import { reviewJson } from "./review-json";
import { pullNumber } from "./shared";

export function registerReviewListRoutes(api: Hono<ApiEnv>, deps: ApiDeps): void {
  api.get("/repos/:owner/:repo/pulls/:number/reviews", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;
    const number = pullNumber(c);
    if (!number) return c.json({ message: "Not Found" }, 404);
    const repo = deps.store.repo(loaded.key);
    const items = (await repo.reviews.list())
      .filter((review) => review.pullNumber === number)
      .sort((left, right) => left.submittedAt - right.submittedAt);
    return sendJson(
      c,
      await Promise.all(items.map((review) => reviewJson(deps, loaded.key, number, review))),
    );
  });
}
