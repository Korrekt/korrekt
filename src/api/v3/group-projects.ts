/**
 * Organisation boards (0088), which supersede 0085's repository-only scope.
 *
 * A board owned by an organisation draws work from every repository that organisation owns,
 * so a card names its repository and the reader is the organisation's reader. The shape is
 * the repository board's with one word changed, because a second kind of board with a
 * different vocabulary would be two features to learn.
 */

import type { Hono } from "hono";

import { canRead, isGroupAdmin } from "../../policy/access";
import type { ProjectCardRecord, ProjectRecord } from "../../store/types";
import {
  accessOf,
  apiError,
  deleteWithAudit,
  forbidden,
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
import { columnJson, projectJson } from "./projects";

export function registerGroupProjectRoutes(api: Hono<ApiEnv>, deps: ApiDeps): void {
  async function readJson(c: ApiContext): Promise<Record<string, unknown> | undefined> {
    return c.req
      .json<Record<string, unknown>>()
      .then((value) => (typeof value === "object" && value !== null ? value : undefined))
      .catch(() => undefined);
  }

  /**
   * Read a board from an organisation: a member may read, only an admin may change.
   *
   * Membership, not "can read a repository here": an organisation board spans repositories,
   * and one of them being public must not publish the board's other cards.
   */
  async function loadOrg(c: ApiContext, mode: "read" | "write") {
    const group = (c.req.param("org") ?? "").toLowerCase();
    const access = await accessOf(c);
    if (mode === "write") {
      if (!isGroupAdmin(access, group)) return forbidden(c);
    } else if (!isGroupAdmin(access, group) && !access.reads.has(group)) {
      return apiError(c, 404, "Not Found");
    }
    return { group, access };
  }

  /**
   * The cards a reader may see: a card whose repository they cannot read is not shown, even
   * though the board itself is. The board's membership rule and a repository's own visibility
   * are two different questions, and a card is drawn from the second.
   */
  async function visibleCards(
    access: Awaited<ReturnType<typeof accessOf>>,
    cards: ProjectCardRecord[],
  ): Promise<ProjectCardRecord[]> {
    const visible: ProjectCardRecord[] = [];
    for (const card of cards) {
      if (!card.repository) continue;
      const meta = await deps.store.repositories.get(card.repository);
      if (!meta || !canRead(access, card.repository, meta)) continue;
      visible.push(card);
    }
    return visible;
  }

  const projectOf = async (group: string, raw: string | undefined) => {
    const id = Number(raw);
    if (!Number.isInteger(id)) return undefined;
    return (await deps.store.groupProjects.list()).find(
      (project) => project.group === group && numericId(project.id) === id,
    );
  };

  const columnOf = async (group: string, raw: string | undefined) => {
    const id = Number(raw);
    if (!Number.isInteger(id)) return undefined;
    for (const project of await deps.store.groupProjects.list()) {
      if (project.group !== group) continue;
      const column = project.columns.find((candidate) => numericId(candidate.id) === id);
      if (column) return { project, column };
    }
    return undefined;
  };

  const cardJson = async (group: string, card: ProjectCardRecord) => {
    const repository = card.repository ?? "";
    const repo = repository ? deps.store.repo(repository) : undefined;
    const issue = repo ? await repo.issues.get(String(card.subjectNumber)) : undefined;
    const pull = issue ? undefined : repo?.pulls.get(String(card.subjectNumber));
    const subject = issue ?? (await pull);
    return {
      id: numericId(card.id),
      node_id: `ProjectCard_${numericId(card.id)}`,
      note: null,
      content_id: numericId(`issue:${repository}:${card.subjectNumber}`),
      content_type: card.subjectKind === "issue" ? "Issue" : "PullRequest",
      number: card.subjectNumber,
      /** The repository the subject lives in: what an organisation card has to say. */
      repository: repository || null,
      title: subject?.title ?? `#${card.subjectNumber}`,
      column_url: `${deps.apiBaseUrl}/orgs/${group}/projects/columns/${numericId(card.columnId)}`,
      position: card.position,
      created_at: new Date(card.createdAt * 1000).toISOString(),
      updated_at: new Date(card.updatedAt * 1000).toISOString(),
    };
  };

  api.get("/orgs/:org/projects", async (c) => {
    const loaded = await loadOrg(c, "read");
    if (loaded instanceof Response) return loaded;
    const projects = (await deps.store.groupProjects.list())
      .filter((project) => project.group === loaded.group)
      .sort((left, right) => left.createdAt - right.createdAt);
    const page = pagination(c);
    setLink(c, projects.length, page);
    return sendJson(
      c,
      paginate(projects, page).map((project) => projectJson(deps, `orgs/${loaded.group}`, project)),
    );
  });

  api.post("/orgs/:org/projects", async (c) => {
    const loaded = await loadOrg(c, "write");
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
      group: loaded.group,
      name,
      body: typeof body.body === "string" ? body.body : "",
      state: "open",
      // The same three columns a repository board opens with (0085), so the two kinds of
      // board behave identically from the first click.
      columns: [
        { id: crypto.randomUUID(), name: "Todo" },
        { id: crypto.randomUUID(), name: "In progress" },
        { id: crypto.randomUUID(), name: "Done" },
      ],
      createdBy: c.get("claims").login,
      createdAt: now,
      updatedAt: now,
    };
    await putWithAudit(c, deps, deps.store.groupProjects, project, 0, {
      action: "project.create",
      scope: loaded.group,
      target: `${loaded.group}#project-${numericId(id)}`,
      detail: { name, owner: "organisation" },
    });
    return sendJson(c, projectJson(deps, `orgs/${loaded.group}`, project), 201);
  });

  api.get("/orgs/:org/projects/:project_id", async (c) => {
    const loaded = await loadOrg(c, "read");
    if (loaded instanceof Response) return loaded;
    const project = await projectOf(loaded.group, c.req.param("project_id"));
    if (!project) return apiError(c, 404, "Not Found");
    return sendJson(c, projectJson(deps, `orgs/${loaded.group}`, project));
  });

  api.patch("/orgs/:org/projects/:project_id", async (c) => {
    const loaded = await loadOrg(c, "write");
    if (loaded instanceof Response) return loaded;
    const project = await projectOf(loaded.group, c.req.param("project_id"));
    if (!project) return apiError(c, 404, "Not Found");
    const body = (await readJson(c)) ?? {};
    const name = typeof body.name === "string" ? body.name.trim() : project.name;
    if (!name) return unprocessable(c, "name cannot be empty.");
    const state =
      body.state === "closed" ? "closed" : body.state === "open" ? "open" : project.state;

    const updated: ProjectRecord = {
      ...project,
      name,
      state,
      body: typeof body.body === "string" ? body.body : project.body,
      version: project.version + 1,
      updatedAt: deps.now(),
    };
    await putWithAudit(c, deps, deps.store.groupProjects, updated, project.version, {
      action: "project.update",
      scope: loaded.group,
      target: `${loaded.group}#project-${numericId(project.id)}`,
      detail: { state },
    });
    return sendJson(c, projectJson(deps, `orgs/${loaded.group}`, updated));
  });

  api.delete("/orgs/:org/projects/:project_id", async (c) => {
    const loaded = await loadOrg(c, "write");
    if (loaded instanceof Response) return loaded;
    const project = await projectOf(loaded.group, c.req.param("project_id"));
    if (!project) return apiError(c, 404, "Not Found");
    // Cards first, so a failed pass is recoverable by retrying (0085's rule).
    for (const card of (await deps.store.groupProjectCards.list()).filter(
      (candidate) => candidate.projectId === project.id,
    )) {
      await deps.store.groupProjectCards.delete(card.id, card.version);
    }
    await deleteWithAudit(c, deps, deps.store.groupProjects, project.id, project.version, {
      action: "project.delete",
      scope: loaded.group,
      target: `${loaded.group}#project-${numericId(project.id)}`,
      detail: { name: project.name },
    });
    return c.body(null, 204);
  });

  api.get("/orgs/:org/projects/:project_id/columns", async (c) => {
    const loaded = await loadOrg(c, "read");
    if (loaded instanceof Response) return loaded;
    const project = await projectOf(loaded.group, c.req.param("project_id"));
    if (!project) return apiError(c, 404, "Not Found");
    return sendJson(
      c,
      project.columns.map((column) => columnJson(deps, `orgs/${loaded.group}`, project, column.id)),
    );
  });

  api.post("/orgs/:org/projects/:project_id/columns", async (c) => {
    const loaded = await loadOrg(c, "write");
    if (loaded instanceof Response) return loaded;
    const project = await projectOf(loaded.group, c.req.param("project_id"));
    if (!project) return apiError(c, 404, "Not Found");
    const body = (await readJson(c)) ?? {};
    const name = typeof body.name === "string" ? body.name.trim() : "";
    if (!name) return unprocessable(c, "name is required.");
    if (project.columns.length >= 20) return unprocessable(c, "A board holds 20 columns.");

    const updated: ProjectRecord = {
      ...project,
      columns: [...project.columns, { id: crypto.randomUUID(), name }],
      version: project.version + 1,
      updatedAt: deps.now(),
    };
    await putWithAudit(c, deps, deps.store.groupProjects, updated, project.version, {
      action: "project.update",
      scope: loaded.group,
      target: `${loaded.group}#project-${numericId(project.id)}`,
      detail: { column: name },
    });
    const column = updated.columns[updated.columns.length - 1];
    return sendJson(c, columnJson(deps, `orgs/${loaded.group}`, updated, column?.id ?? ""), 201);
  });

  api.patch("/orgs/:org/projects/columns/:column_id", async (c) => {
    const loaded = await loadOrg(c, "write");
    if (loaded instanceof Response) return loaded;
    const found = await columnOf(loaded.group, c.req.param("column_id"));
    if (!found) return apiError(c, 404, "Not Found");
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
    await putWithAudit(c, deps, deps.store.groupProjects, updated, found.project.version, {
      action: "project.update",
      scope: loaded.group,
      target: `${loaded.group}#project-${numericId(found.project.id)}`,
      detail: { column: name },
    });
    return sendJson(c, columnJson(deps, `orgs/${loaded.group}`, updated, found.column.id));
  });

  api.delete("/orgs/:org/projects/columns/:column_id", async (c) => {
    const loaded = await loadOrg(c, "write");
    if (loaded instanceof Response) return loaded;
    const found = await columnOf(loaded.group, c.req.param("column_id"));
    if (!found) return apiError(c, 404, "Not Found");
    for (const card of (await deps.store.groupProjectCards.list()).filter(
      (candidate) => candidate.columnId === found.column.id,
    )) {
      await deps.store.groupProjectCards.delete(card.id, card.version);
    }
    const updated: ProjectRecord = {
      ...found.project,
      columns: found.project.columns.filter((column) => column.id !== found.column.id),
      version: found.project.version + 1,
      updatedAt: deps.now(),
    };
    await putWithAudit(c, deps, deps.store.groupProjects, updated, found.project.version, {
      action: "project.update",
      scope: loaded.group,
      target: `${loaded.group}#project-${numericId(found.project.id)}`,
      detail: { removed_column: found.column.name },
    });
    return c.body(null, 204);
  });

  api.get("/orgs/:org/projects/columns/:column_id/cards", async (c) => {
    const loaded = await loadOrg(c, "read");
    if (loaded instanceof Response) return loaded;
    const found = await columnOf(loaded.group, c.req.param("column_id"));
    if (!found) return apiError(c, 404, "Not Found");
    const cards = (await visibleCards(loaded.access, await deps.store.groupProjectCards.list()))
      .filter((card) => card.columnId === found.column.id)
      .sort((left, right) => left.position - right.position);
    return sendJson(c, await Promise.all(cards.map((card) => cardJson(loaded.group, card))));
  });

  api.post("/orgs/:org/projects/columns/:column_id/cards", async (c) => {
    const loaded = await loadOrg(c, "write");
    if (loaded instanceof Response) return loaded;
    const found = await columnOf(loaded.group, c.req.param("column_id"));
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
    if (existing) return sendJson(c, await cardJson(loaded.group, existing), 200);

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
    return sendJson(c, await cardJson(loaded.group, card), 201);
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
    return sendJson(c, await cardJson(loaded.group, updated));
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

  /** What the board page draws: the columns, each with its cards. */
  api.get("/orgs/:org/projects/:project_id/board", async (c) => {
    const loaded = await loadOrg(c, "read");
    if (loaded instanceof Response) return loaded;
    const project = await projectOf(loaded.group, c.req.param("project_id"));
    if (!project) return apiError(c, 404, "Not Found");
    const cards = await visibleCards(loaded.access, await deps.store.groupProjectCards.list());
    return sendJson(c, {
      project: projectJson(deps, `orgs/${loaded.group}`, project),
      columns: await Promise.all(
        project.columns.map(async (column) => ({
          ...columnJson(deps, `orgs/${loaded.group}`, project, column.id),
          cards: await Promise.all(
            cards
              .filter((card) => card.columnId === column.id)
              .sort((left, right) => left.position - right.position)
              .map((card) => cardJson(loaded.group, card)),
          ),
        })),
      ),
    });
  });
}
