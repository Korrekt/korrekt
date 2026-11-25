import type { Hono } from "hono";

import type { ProjectCardRecord } from "../../../store/types";
import {
  deleteWithAudit,
  loadRepo,
  numericId,
  putWithAudit,
  sendJson,
  unprocessable,
  type ApiDeps,
  type ApiEnv,
} from "../helpers";
import { cardJson, columnOf, readJson } from "./shared";

export function registerProjectCards(api: Hono<ApiEnv>, deps: ApiDeps): void {
  api.get("/repos/:owner/:repo/projects/columns/:column_id/cards", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;
    const found = await columnOf(deps, loaded.key, c.req.param("column_id"));
    if (!found) return c.json({ message: "Not Found" }, 404);
    const cards = (await deps.store.repo(loaded.key).projectCards.list())
      .filter((card) => card.columnId === found.column.id)
      .sort((left, right) => left.position - right.position || left.createdAt - right.createdAt);
    return sendJson(c, await Promise.all(cards.map((card) => cardJson(deps, loaded.key, card))));
  });

  api.post("/repos/:owner/:repo/projects/columns/:column_id/cards", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;
    const found = await columnOf(deps, loaded.key, c.req.param("column_id"));
    if (!found) return c.json({ message: "Not Found" }, 404);
    const body = (await readJson(c)) ?? {};

    // A number is what a person has; content_id is what a client has. Either names one
    // record in this repository, and a pull shares the issue number space.
    let number = typeof body.number === "number" ? body.number : undefined;
    if (number === undefined && typeof body.content_id === "number") {
      const repo = deps.store.repo(loaded.key);
      const candidates = [
        ...(await repo.issues.list()).map((issue) => ({ ...issue, kind: "issue" as const })),
        ...(await repo.pulls.list()).map((pull) => ({ ...pull, kind: "pull" as const })),
      ];
      number = candidates.find(
        (candidate) => numericId(`issue:${loaded.key}:${candidate.number}`) === body.content_id,
      )?.number;
    }
    if (number === undefined || !Number.isInteger(number)) {
      return unprocessable(c, "number (or content_id) must name an issue or pull here.");
    }
    const repo = deps.store.repo(loaded.key);
    const pull = await repo.pulls.get(String(number));
    const issue = await repo.issues.get(String(number));
    if (!pull && !issue) {
      return unprocessable(c, `#${number} is not an issue or pull request here.`);
    }
    const subjectKind = pull ? "pull" : "issue";
    const id = `${found.project.id}:${subjectKind}:${number}`;
    const existing = await repo.projectCards.get(id);
    if (existing) return sendJson(c, await cardJson(deps, loaded.key, existing), 200);

    const siblings = (await repo.projectCards.list()).filter(
      (card) => card.columnId === found.column.id,
    );
    const now = deps.now();
    const card: ProjectCardRecord = {
      id,
      version: 1,
      projectId: found.project.id,
      columnId: found.column.id,
      subjectKind,
      subjectNumber: number,
      position: siblings.length,
      createdAt: now,
      updatedAt: now,
    };
    await putWithAudit(c, deps, repo.projectCards, card, 0, {
      action: "project.card",
      scope: loaded.key,
      target: `${loaded.key}#${number}`,
      detail: { project: found.project.name, column: found.column.name, added: true },
    });
    return sendJson(c, await cardJson(deps, loaded.key, card), 201);
  });

  api.patch("/repos/:owner/:repo/projects/columns/cards/:card_id", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;
    const id = Number(c.req.param("card_id"));
    const repo = deps.store.repo(loaded.key);
    const card = (await repo.projectCards.list()).find(
      (candidate) => numericId(candidate.id) === id,
    );
    if (!card) return c.json({ message: "Not Found" }, 404);
    const body = (await readJson(c)) ?? {};

    // Moving a card is a column change, a position, or both — one write either way.
    const project = (await repo.projects.list()).find(
      (candidate) => candidate.id === card.projectId,
    );
    if (!project) return c.json({ message: "Not Found" }, 404);
    let columnId = card.columnId;
    if (typeof body.column_id === "number") {
      const wanted = project.columns.find((column) => numericId(column.id) === body.column_id);
      if (!wanted) return unprocessable(c, "column_id names no column on this board.");
      columnId = wanted.id;
    }
    const position =
      typeof body.position === "number" && Number.isInteger(body.position) && body.position >= 0
        ? body.position
        : card.position;
    const updated: ProjectCardRecord = {
      ...card,
      columnId,
      position,
      version: card.version + 1,
      updatedAt: deps.now(),
    };
    await putWithAudit(c, deps, repo.projectCards, updated, card.version, {
      action: "project.card",
      scope: loaded.key,
      target: `${loaded.key}#${card.subjectNumber}`,
      detail: { project: project.name, column: columnId, moved: true },
    });
    return sendJson(c, await cardJson(deps, loaded.key, updated));
  });

  api.delete("/repos/:owner/:repo/projects/columns/cards/:card_id", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;
    const id = Number(c.req.param("card_id"));
    const repo = deps.store.repo(loaded.key);
    const card = (await repo.projectCards.list()).find(
      (candidate) => numericId(candidate.id) === id,
    );
    if (!card) return c.json({ message: "Not Found" }, 404);
    await deleteWithAudit(c, deps, repo.projectCards, card.id, card.version, {
      action: "project.card",
      scope: loaded.key,
      target: `${loaded.key}#${card.subjectNumber}`,
      detail: { removed: true },
    });
    return c.body(null, 204);
  });
}
