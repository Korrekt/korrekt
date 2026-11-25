import type { Hono } from "hono";

import type { ProjectCardRecord, ProjectRecord } from "../../store/types";
import {
  deleteWithAudit,
  loadRepo,
  numericId,
  paginate,
  pagination,
  putWithAudit,
  sendJson,
  setLink,
  unprocessable,
  type ApiContext,
  type ApiDeps,
  type ApiEnv,
} from "./helpers";

/**
 * Project boards (0085).
 *
 * GitHub's Projects (classic) shape, which is what `gh api` and the older clients address:
 * a project has ordered columns, a card is an issue or a pull, and moving a card is one
 * update. Boards are per repository; an organisation board is a different record and is
 * not invented here.
 *
 * A project id is numeric in every answer, because that is what a client passes back; the
 * store keeps the id as a string like every other record.
 */

export function projectJson(deps: ApiDeps, key: string, project: ProjectRecord) {
  return {
    id: numericId(project.id),
    node_id: `Project_${numericId(project.id)}`,
    name: project.name,
    body: project.body,
    state: project.state,
    number: numericId(project.id),
    creator: { login: project.createdBy },
    created_at: new Date(project.createdAt * 1000).toISOString(),
    updated_at: new Date(project.updatedAt * 1000).toISOString(),
    html_url: `${deps.publicUrl}/${key}/projects/${numericId(project.id)}`,
    url: `${deps.apiBaseUrl}/repos/${key}/projects/${numericId(project.id)}`,
    columns_url: `${deps.apiBaseUrl}/repos/${key}/projects/${numericId(project.id)}/columns`,
    cards_url: `${deps.apiBaseUrl}/repos/${key}/projects/columns/{column_id}/cards`,
  };
}

export function columnJson(deps: ApiDeps, key: string, project: ProjectRecord, columnId: string) {
  const column = project.columns.find((candidate) => candidate.id === columnId);
  return {
    id: numericId(columnId),
    node_id: `ProjectColumn_${numericId(columnId)}`,
    name: column?.name ?? "",
    url: `${deps.apiBaseUrl}/repos/${key}/projects/columns/${numericId(columnId)}`,
    project_url: `${deps.apiBaseUrl}/repos/${key}/projects/${numericId(project.id)}`,
    cards_url: `${deps.apiBaseUrl}/repos/${key}/projects/columns/${numericId(columnId)}/cards`,
    created_at: new Date(project.createdAt * 1000).toISOString(),
    updated_at: new Date(project.updatedAt * 1000).toISOString(),
  };
}

export function registerProjectRoutes(api: Hono<ApiEnv>, deps: ApiDeps): void {
  async function readJson(c: ApiContext): Promise<Record<string, unknown> | undefined> {
    return c.req
      .json<Record<string, unknown>>()
      .then((value) => (typeof value === "object" && value !== null ? value : undefined))
      .catch(() => undefined);
  }

  const projectOf = async (key: string, raw: string | undefined) => {
    const id = Number(raw);
    if (!Number.isInteger(id)) return undefined;
    const projects = await deps.store.repo(key).projects.list();
    return projects.find((project) => numericId(project.id) === id);
  };

  /** The project a column belongs to, whichever route names the column. */
  const columnOf = async (key: string, raw: string | undefined) => {
    const id = Number(raw);
    if (!Number.isInteger(id)) return undefined;
    for (const project of await deps.store.repo(key).projects.list()) {
      const column = project.columns.find((candidate) => numericId(candidate.id) === id);
      if (column) return { project, column };
    }
    return undefined;
  };

  const cardJson = async (key: string, card: ProjectCardRecord) => {
    const repo = deps.store.repo(key);
    const issue = await repo.issues.get(String(card.subjectNumber));
    const pull = issue ? undefined : await repo.pulls.get(String(card.subjectNumber));
    const subject = issue ?? pull;
    return {
      id: numericId(card.id),
      node_id: `ProjectCard_${numericId(card.id)}`,
      note: null,
      content_id: numericId(`issue:${key}:${card.subjectNumber}`),
      content_type: card.subjectKind === "issue" ? "Issue" : "PullRequest",
      number: card.subjectNumber,
      title: subject?.title ?? `#${card.subjectNumber}`,
      column_url: `${deps.apiBaseUrl}/repos/${key}/projects/columns/${numericId(card.columnId)}`,
      position: card.position,
      created_at: new Date(card.createdAt * 1000).toISOString(),
      updated_at: new Date(card.updatedAt * 1000).toISOString(),
    };
  };

  api.get("/repos/:owner/:repo/projects", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;
    const projects = (await deps.store.repo(loaded.key).projects.list()).sort(
      (left, right) => left.createdAt - right.createdAt,
    );
    const page = pagination(c);
    setLink(c, projects.length, page);
    return sendJson(
      c,
      paginate(projects, page).map((project) => projectJson(deps, loaded.key, project)),
    );
  });

  api.post("/repos/:owner/:repo/projects", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;
    const body = (await readJson(c)) ?? {};
    const name = typeof body.name === "string" ? body.name.trim() : "";
    if (!name) return unprocessable(c, "name is required.");
    if (name.length > 100) return unprocessable(c, "name is at most 100 characters.");

    const now = deps.now();
    const id = crypto.randomUUID();
    const project: ProjectRecord = {
      id,
      version: 1,
      name,
      body: typeof body.body === "string" ? body.body : "",
      state: "open",
      // A new board opens with the three columns every board starts with, in the order
      // work moves: nothing, doing, done. Renaming and reordering are edits of this list.
      columns: [
        { id: crypto.randomUUID(), name: "Todo" },
        { id: crypto.randomUUID(), name: "In progress" },
        { id: crypto.randomUUID(), name: "Done" },
      ],
      createdBy: c.get("claims").login,
      createdAt: now,
      updatedAt: now,
    };
    await putWithAudit(c, deps, deps.store.repo(loaded.key).projects, project, 0, {
      action: "project.create",
      scope: loaded.key,
      target: `${loaded.key}#project-${numericId(id)}`,
      detail: { name },
    });
    return sendJson(c, projectJson(deps, loaded.key, project), 201);
  });

  api.get("/repos/:owner/:repo/projects/:project_id", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;
    const project = await projectOf(loaded.key, c.req.param("project_id"));
    if (!project) return c.json({ message: "Not Found" }, 404);
    return sendJson(c, projectJson(deps, loaded.key, project));
  });

  api.patch("/repos/:owner/:repo/projects/:project_id", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;
    const project = await projectOf(loaded.key, c.req.param("project_id"));
    if (!project) return c.json({ message: "Not Found" }, 404);
    const body = (await readJson(c)) ?? {};

    const updated: ProjectRecord = {
      ...project,
      ...(typeof body.name === "string" && body.name.trim() ? { name: body.name.trim() } : {}),
      ...(typeof body.body === "string" ? { body: body.body } : {}),
      ...(body.state === "open" || body.state === "closed" ? { state: body.state } : {}),
      version: project.version + 1,
      updatedAt: deps.now(),
    };
    await putWithAudit(c, deps, deps.store.repo(loaded.key).projects, updated, project.version, {
      action: "project.update",
      scope: loaded.key,
      target: `${loaded.key}#project-${numericId(project.id)}`,
      detail: { state: updated.state },
    });
    return sendJson(c, projectJson(deps, loaded.key, updated));
  });

  api.delete("/repos/:owner/:repo/projects/:project_id", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;
    const repo = deps.store.repo(loaded.key);
    const project = await projectOf(loaded.key, c.req.param("project_id"));
    if (!project) return c.json({ message: "Not Found" }, 404);

    // The cards are the board's, so they go with it. Deleting the project last keeps a
    // failed pass recoverable: a retry finds the project and finishes the cards.
    for (const card of (await repo.projectCards.list()).filter(
      (candidate) => candidate.projectId === project.id,
    )) {
      await repo.projectCards.delete(card.id, card.version);
    }
    await deleteWithAudit(c, deps, repo.projects, project.id, project.version, {
      action: "project.delete",
      scope: loaded.key,
      target: `${loaded.key}#project-${numericId(project.id)}`,
      detail: { name: project.name },
    });
    return c.body(null, 204);
  });

  api.get("/repos/:owner/:repo/projects/:project_id/columns", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;
    const project = await projectOf(loaded.key, c.req.param("project_id"));
    if (!project) return c.json({ message: "Not Found" }, 404);
    return sendJson(
      c,
      project.columns.map((column) => columnJson(deps, loaded.key, project, column.id)),
    );
  });

  api.post("/repos/:owner/:repo/projects/:project_id/columns", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;
    const project = await projectOf(loaded.key, c.req.param("project_id"));
    if (!project) return c.json({ message: "Not Found" }, 404);
    const body = (await readJson(c)) ?? {};
    const name = typeof body.name === "string" ? body.name.trim() : "";
    if (!name) return unprocessable(c, "name is required.");

    const columnId = crypto.randomUUID();
    const updated: ProjectRecord = {
      ...project,
      columns: [...project.columns, { id: columnId, name }],
      version: project.version + 1,
      updatedAt: deps.now(),
    };
    await putWithAudit(c, deps, deps.store.repo(loaded.key).projects, updated, project.version, {
      action: "project.update",
      scope: loaded.key,
      target: `${loaded.key}#project-${numericId(project.id)}`,
      detail: { column_added: name },
    });
    return sendJson(c, columnJson(deps, loaded.key, updated, columnId), 201);
  });

  api.patch("/repos/:owner/:repo/projects/columns/:column_id", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;
    const found = await columnOf(loaded.key, c.req.param("column_id"));
    if (!found) return c.json({ message: "Not Found" }, 404);
    const body = (await readJson(c)) ?? {};
    const name = typeof body.name === "string" ? body.name.trim() : "";
    if (!name) return unprocessable(c, "name is required.");

    const updated: ProjectRecord = {
      ...found.project,
      columns: found.project.columns.map((column) =>
        column.id === found.column.id ? { ...column, name } : column,
      ),
      version: found.project.version + 1,
      updatedAt: deps.now(),
    };
    await putWithAudit(
      c,
      deps,
      deps.store.repo(loaded.key).projects,
      updated,
      found.project.version,
      {
        action: "project.update",
        scope: loaded.key,
        target: `${loaded.key}#project-${numericId(found.project.id)}`,
        detail: { column_renamed: name },
      },
    );
    return sendJson(c, columnJson(deps, loaded.key, updated, found.column.id));
  });

  api.delete("/repos/:owner/:repo/projects/columns/:column_id", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;
    const found = await columnOf(loaded.key, c.req.param("column_id"));
    if (!found) return c.json({ message: "Not Found" }, 404);
    const repo = deps.store.repo(loaded.key);
    for (const card of (await repo.projectCards.list()).filter(
      (candidate) => candidate.columnId === found.column.id,
    )) {
      await repo.projectCards.delete(card.id, card.version);
    }
    const updated: ProjectRecord = {
      ...found.project,
      columns: found.project.columns.filter((column) => column.id !== found.column.id),
      version: found.project.version + 1,
      updatedAt: deps.now(),
    };
    await putWithAudit(c, deps, repo.projects, updated, found.project.version, {
      action: "project.update",
      scope: loaded.key,
      target: `${loaded.key}#project-${numericId(found.project.id)}`,
      detail: { column_removed: found.column.name },
    });
    return c.body(null, 204);
  });

  api.get("/repos/:owner/:repo/projects/columns/:column_id/cards", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;
    const found = await columnOf(loaded.key, c.req.param("column_id"));
    if (!found) return c.json({ message: "Not Found" }, 404);
    const cards = (await deps.store.repo(loaded.key).projectCards.list())
      .filter((card) => card.columnId === found.column.id)
      .sort((left, right) => left.position - right.position || left.createdAt - right.createdAt);
    return sendJson(c, await Promise.all(cards.map((card) => cardJson(loaded.key, card))));
  });

  api.post("/repos/:owner/:repo/projects/columns/:column_id/cards", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;
    const found = await columnOf(loaded.key, c.req.param("column_id"));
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
    if (existing) return sendJson(c, await cardJson(loaded.key, existing), 200);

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
    return sendJson(c, await cardJson(loaded.key, card), 201);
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
    return sendJson(c, await cardJson(loaded.key, updated));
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

  /** What the board page draws: the project's columns, each with its cards. */
  api.get("/repos/:owner/:repo/projects/:project_id/board", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;
    const project = await projectOf(loaded.key, c.req.param("project_id"));
    if (!project) return c.json({ message: "Not Found" }, 404);
    const cards = await deps.store.repo(loaded.key).projectCards.list();
    return sendJson(c, {
      project: projectJson(deps, loaded.key, project),
      columns: await Promise.all(
        project.columns.map(async (column) => ({
          ...columnJson(deps, loaded.key, project, column.id),
          cards: await Promise.all(
            cards
              .filter((card) => card.columnId === column.id)
              .sort((left, right) => left.position - right.position)
              .map((card) => cardJson(loaded.key, card)),
          ),
        })),
      ),
    });
  });
}
