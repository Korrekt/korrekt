import type { Hono } from "hono";

import type { ProjectCardRecord } from "../../../store/types";
import {
  apiError,
  deleteWithAudit,
  numericId,
  putWithAudit,
  sendJson,
  unprocessable,
  type ApiDeps,
  type ApiEnv,
} from "../helpers";
import { cardJson, columnOf, loadOrg, readJson, visibleCards } from "./shared";

export function registerGroupProjectCards(api: Hono<ApiEnv>, deps: ApiDeps): void {
  api.get("/orgs/:org/projects/columns/:column_id/cards", async (c) => {
    const loaded = await loadOrg(c, "read");
    if (loaded instanceof Response) return loaded;
    const found = await columnOf(deps, loaded.group, c.req.param("column_id"));
    if (!found) return apiError(c, 404, "Not Found");
    const cards = (
      await visibleCards(deps, loaded.access, await deps.store.groupProjectCards.list())
    )
      .filter((card) => card.columnId === found.column.id)
      .sort((left, right) => left.position - right.position);
    return sendJson(c, await Promise.all(cards.map((card) => cardJson(deps, loaded.group, card))));
  });

  api.post("/orgs/:org/projects/columns/:column_id/cards", async (c) => {
    const loaded = await loadOrg(c, "write");
    if (loaded instanceof Response) return loaded;
    const found = await columnOf(deps, loaded.group, c.req.param("column_id"));
    if (!found) return apiError(c, 404, "Not Found");
    const body = (await readJson(c)) ?? {};

    // A card on an organisation board names its repository, because the board does not:
    // the subject could be in any of them, and a number alone is ambiguous between repos.
    const repository = typeof body.repository === "string" ? body.repository.toLowerCase() : "";
    const number = typeof body.number === "number" ? body.number : Number.NaN;
    if (!repository) return unprocessable(c, "repository is required on an organisation board.");
    if (repository.split("/")[0] !== loaded.group) {
      return unprocessable(c, `${repository} is not a repository of ${loaded.group}.`);
    }
    if (!Number.isInteger(number)) return unprocessable(c, "number must name an issue or pull.");

    const repo = deps.store.repo(repository);
    const pull = await repo.pulls.get(String(number));
    const issue = await repo.issues.get(String(number));
    if (!pull && !issue) {
      return unprocessable(c, `#${number} is not an issue or pull request in ${repository}.`);
    }
    const subjectKind = pull ? "pull" : "issue";
    const id = `${found.project.id}:${repository}:${subjectKind}:${number}`;
    const existing = await deps.store.groupProjectCards.get(id);
    if (existing) return sendJson(c, await cardJson(deps, loaded.group, existing), 200);

    const siblings = (await deps.store.groupProjectCards.list()).filter(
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
      repository,
      position: siblings.length,
      createdAt: now,
      updatedAt: now,
    };
    await putWithAudit(c, deps, deps.store.groupProjectCards, card, 0, {
      action: "project.card",
      scope: loaded.group,
      target: `${repository}#${number}`,
      detail: { project: found.project.name, column: found.column.name, added: true },
    });
    return sendJson(c, await cardJson(deps, loaded.group, card), 201);
  });

  api.patch("/orgs/:org/projects/columns/cards/:card_id", async (c) => {
    const loaded = await loadOrg(c, "write");
    if (loaded instanceof Response) return loaded;
    const id = Number(c.req.param("card_id"));
    const card = (await deps.store.groupProjectCards.list()).find(
      (candidate) => numericId(candidate.id) === id,
    );
    if (!card) return apiError(c, 404, "Not Found");
    const project = (await deps.store.groupProjects.list()).find(
      (candidate) => candidate.id === card.projectId && candidate.group === loaded.group,
    );
    if (!project) return apiError(c, 404, "Not Found");
    const body = (await readJson(c)) ?? {};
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
    await putWithAudit(c, deps, deps.store.groupProjectCards, updated, card.version, {
      action: "project.card",
      scope: loaded.group,
      target: `${card.repository ?? ""}#${card.subjectNumber}`,
      detail: { project: project.name, column: columnId, moved: true },
    });
    return sendJson(c, await cardJson(deps, loaded.group, updated));
  });

  api.delete("/orgs/:org/projects/columns/cards/:card_id", async (c) => {
    const loaded = await loadOrg(c, "write");
    if (loaded instanceof Response) return loaded;
    const id = Number(c.req.param("card_id"));
    const card = (await deps.store.groupProjectCards.list()).find(
      (candidate) => numericId(candidate.id) === id,
    );
    if (!card) return apiError(c, 404, "Not Found");
    await deleteWithAudit(c, deps, deps.store.groupProjectCards, card.id, card.version, {
      action: "project.card",
      scope: loaded.group,
      target: `${card.repository ?? ""}#${card.subjectNumber}`,
      detail: { removed: true },
    });
    return c.body(null, 204);
  });
}
