import { canRead, isGroupAdmin } from "../../../policy/access";
import type { ProjectCardRecord, ProjectRecord } from "../../../store/types";
import {
  accessOf,
  apiError,
  forbidden,
  numericId,
  type ApiContext,
  type ApiDeps,
} from "../helpers";

export async function readJson(c: ApiContext): Promise<Record<string, unknown> | undefined> {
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
export async function loadOrg(c: ApiContext, mode: "read" | "write") {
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
export async function visibleCards(
  deps: ApiDeps,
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

export async function projectOf(
  deps: ApiDeps,
  group: string,
  raw: string | undefined,
): Promise<ProjectRecord | undefined> {
  const id = Number(raw);
  if (!Number.isInteger(id)) return undefined;
  return (await deps.store.groupProjects.list()).find(
    (project) => project.group === group && numericId(project.id) === id,
  );
}

export async function columnOf(deps: ApiDeps, group: string, raw: string | undefined) {
  const id = Number(raw);
  if (!Number.isInteger(id)) return undefined;
  for (const project of await deps.store.groupProjects.list()) {
    if (project.group !== group) continue;
    const column = project.columns.find((candidate) => numericId(candidate.id) === id);
    if (column) return { project, column };
  }
  return undefined;
}

export async function cardJson(deps: ApiDeps, group: string, card: ProjectCardRecord) {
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
}
