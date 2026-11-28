import type { SearchSubject } from "../../lib/search-query";
import { mentionsOf } from "../../policy/mentions";
import type { IssueSummary } from "../pages";
import type { WebRuntime } from "./chain";
import type { RepoJson, WebContext } from "./types";

/**
 * The read behind every page that spans repositories (0112).
 *
 * Access is decided once, by `/user/repos` (0073); each repository's issues are then read
 * from the store the way the dashboard read them. Nothing is indexed for this: a global
 * index of "everything you can see" would be a second answer to a question access already
 * answers per repository, so the repositories are capped instead and the filter names any
 * the cap left out.
 */

/** One API page of repositories. Reading more than this is the filter's job, not a scroll. */
export const REPOSITORY_CAP = 100;

export interface CrossScopeEntry {
  row: IssueSummary;
  subject: SearchSubject;
  /**
   * The card's stored `position` on its repository's open board, when one exists (0113).
   * A board record is an ordering and nothing else now; the column is the issue's status.
   */
  position?: number;
}

export interface CrossScope {
  repositories: RepoJson[];
  entries: CrossScopeEntry[];
}

const iso = (seconds: number) => new Date(seconds * 1000).toISOString();
const day = (seconds?: number) =>
  seconds === undefined ? null : new Date(seconds * 1000).toISOString().slice(0, 10);

/** The issue numbers a repository's open board has an order for, with that order. */
async function boardPositions(rt: WebRuntime, key: string): Promise<Map<number, number>> {
  const repo = rt.deps.deps.store.repo(key);
  const project = (await repo.projects.list()).find((row) => row.state === "open");
  if (!project) return new Map();
  const cards = (await repo.projectCards.list()).filter(
    (card) => card.projectId === project.id && card.subjectKind === "issue",
  );
  return new Map(cards.map((card) => [card.subjectNumber, card.position]));
}

export async function readCrossScope(
  c: WebContext,
  rt: WebRuntime,
  options: { wantsComments?: boolean; withPositions?: boolean } = {},
): Promise<CrossScope> {
  const repositories =
    (await rt.apiJson<RepoJson[]>(c, `/user/repos?per_page=${REPOSITORY_CAP}`)) ?? [];
  const entries: CrossScopeEntry[] = [];

  for (const repository of repositories) {
    const key = repository.full_name;
    const store = rt.deps.deps.store;
    const meta = await store.repositories.get(key);
    const repo = store.repo(key);
    const colors = new Map((await repo.labels.list()).map((label) => [label.name, label.color]));
    const milestones = new Map(
      (await repo.milestones.list()).map((milestone) => [milestone.number, milestone]),
    );
    const comments = new Map<number, string[]>();
    if (options.wantsComments) {
      for (const comment of await repo.comments.list()) {
        if (comment.subjectType !== "issue") continue;
        const bodies = comments.get(comment.subjectNumber) ?? [];
        bodies.push(comment.body);
        comments.set(comment.subjectNumber, bodies);
      }
    }
    const positions = options.withPositions ? await boardPositions(rt, key) : undefined;

    for (const issue of await repo.issues.list()) {
      const texts = comments.get(issue.number) ?? [];
      const milestone = issue.milestone === undefined ? undefined : milestones.get(issue.milestone);
      const subject: SearchSubject = {
        kind: "issue",
        repo: key,
        title: issue.title,
        body: issue.body,
        comments: texts,
        state: issue.state,
        author: issue.author.login,
        assignees: issue.assignees,
        labels: issue.labels,
        milestone: milestone?.title ?? "",
        milestoneNumber: issue.milestone ?? 0,
        mentions: texts.flatMap((body) => mentionsOf(body)),
        createdAt: issue.createdAt,
        updatedAt: issue.updatedAt,
        commentCount: issue.commentCount,
        archived: meta?.archived ?? false,
        topics: meta?.topics ?? [],
      };
      const row: IssueSummary = {
        repo: key,
        number: issue.number,
        title: issue.title,
        state: issue.state,
        user: { login: issue.author.login },
        labels: issue.labels.map((name) => ({ name, color: colors.get(name) ?? "888888" })),
        assignees: issue.assignees.map((login) => ({ login })),
        milestone: milestone
          ? { number: milestone.number, title: milestone.title, due_on: day(milestone.dueOn) }
          : null,
        comments: issue.commentCount,
        updated_at: iso(issue.updatedAt),
        ...(issue.closedAt === undefined ? {} : { closed_at: iso(issue.closedAt) }),
        priority: issue.priority ?? null,
        ...(issue.status ? { status: issue.status } : {}),
        start_on: day(issue.startOn),
        due_on: day(issue.dueOn),
      };
      const position = positions?.get(issue.number);
      entries.push({ row, subject, ...(position === undefined ? {} : { position }) });
    }
  }

  return { repositories, entries };
}
