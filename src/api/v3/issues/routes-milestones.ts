import type { Hono } from "hono";

import type { MilestoneRecord } from "../../../store/types";
import {
  actorFromClaims,
  loadRepo,
  paginate,
  pagination,
  sendJson,
  setLink,
  unprocessable,
  type ApiDeps,
  type ApiEnv,
} from "../helpers";
import { milestoneJson } from "./milestones";
import { readJson } from "./shared";

export function registerMilestoneRoutes(api: Hono<ApiEnv>, deps: ApiDeps): void {
  // ── milestones ──────────────────────────────────────────────────────────
  api.get("/repos/:owner/:repo/milestones", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;
    const state = c.req.query("state") ?? "open";
    const items = (await deps.store.repo(loaded.key).milestones.list()).filter(
      (milestone) => state === "all" || milestone.state === state,
    );
    const page = pagination(c);
    setLink(c, items.length, page);
    return sendJson(
      c,
      await Promise.all(
        paginate(items, page).map((milestone) => milestoneJson(deps, loaded.key, milestone)),
      ),
    );
  });

  api.post("/repos/:owner/:repo/milestones", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;
    const body = await readJson(c);
    const title = typeof body?.title === "string" ? body.title.trim() : "";
    if (!body || !title) return unprocessable(c, "title is required.");

    const repo = deps.store.repo(loaded.key);
    const number = await repo.allocate("milestone");
    const now = deps.now();
    const milestone: MilestoneRecord = {
      id: String(number),
      version: 1,
      number,
      title,
      description: typeof body.description === "string" ? body.description : "",
      state: "open",
      creator: actorFromClaims(loaded.claims, deps.publicUrl),
      ...(typeof body.due_on === "string" && body.due_on
        ? { dueOn: Math.floor(new Date(body.due_on).getTime() / 1000) }
        : {}),
      createdAt: now,
      updatedAt: now,
    };
    await repo.milestones.put(milestone, 0);
    return sendJson(c, await milestoneJson(deps, loaded.key, milestone), 201);
  });

  api.get("/repos/:owner/:repo/milestones/:milestone", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;
    const number = Number(c.req.param("milestone"));
    const milestone = await deps.store.repo(loaded.key).milestones.get(String(number));
    if (!milestone) return c.json({ message: "Not Found" }, 404);
    return sendJson(c, await milestoneJson(deps, loaded.key, milestone));
  });

  api.patch("/repos/:owner/:repo/milestones/:milestone", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;
    const number = Number(c.req.param("milestone"));
    const body = await readJson(c);
    const repo = deps.store.repo(loaded.key);
    const milestone = await repo.milestones.get(String(number));
    if (!milestone || !body) return c.json({ message: "Not Found" }, 404);

    const updated: MilestoneRecord = {
      ...milestone,
      title: typeof body.title === "string" ? body.title : milestone.title,
      description: typeof body.description === "string" ? body.description : milestone.description,
      state: body.state === "closed" ? "closed" : body.state === "open" ? "open" : milestone.state,
      updatedAt: deps.now(),
      version: milestone.version + 1,
    };
    await repo.milestones.put(updated, milestone.version);
    return sendJson(c, await milestoneJson(deps, loaded.key, updated));
  });

  api.delete("/repos/:owner/:repo/milestones/:milestone", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;
    const number = Number(c.req.param("milestone"));
    const repo = deps.store.repo(loaded.key);
    const milestone = await repo.milestones.get(String(number));
    if (!milestone) return c.json({ message: "Not Found" }, 404);
    await repo.milestones.delete(milestone.id, milestone.version);
    return c.body(null, 204);
  });
}
