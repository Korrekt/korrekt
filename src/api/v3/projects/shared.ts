import type { ProjectCardRecord, ProjectRecord } from "../../../store/types";
import { numericId, type ApiContext, type ApiDeps } from "../helpers";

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

export async function readJson(c: ApiContext): Promise<Record<string, unknown> | undefined> {
  return c.req
    .json<Record<string, unknown>>()
    .then((value) => (typeof value === "object" && value !== null ? value : undefined))
    .catch(() => undefined);
}

export async function projectOf(
  deps: ApiDeps,
  key: string,
  raw: string | undefined,
): Promise<ProjectRecord | undefined> {
  const id = Number(raw);
  if (!Number.isInteger(id)) return undefined;
  const projects = await deps.store.repo(key).projects.list();
  return projects.find((project) => numericId(project.id) === id);
}

/** The project a column belongs to, whichever route names the column. */
export async function columnOf(deps: ApiDeps, key: string, raw: string | undefined) {
  const id = Number(raw);
  if (!Number.isInteger(id)) return undefined;
  for (const project of await deps.store.repo(key).projects.list()) {
    const column = project.columns.find((candidate) => numericId(candidate.id) === id);
    if (column) return { project, column };
  }
  return undefined;
}

export async function cardJson(deps: ApiDeps, key: string, card: ProjectCardRecord) {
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
}
