import { reactionsFor, summariseReactions } from "../../../../store/reactions";
import { type LabelRecord, type MilestoneRecord } from "../../../../store/types";
import { iso, nodeId } from "../../../v3/helpers";
import { type GraphQLContext } from "../core";
import { type RepoObject } from "./repository";

export interface IssueObject {
  __typename: "Issue";
  id: string;
  key: string;
  number: number;
  title: string;
  body: string;
  url: string;
  state: "OPEN" | "CLOSED";
  stateReason: string | null;
  /** The stage of work (0114); null is Untriaged, which is absence rather than a value. */
  status: string | null;
  createdAt: string;
  updatedAt: string;
  closedAt: string | null;
  authorLogin: string;
  labels: LabelRecord[];
  assignees: string[];
  milestoneNumber?: number;
  locked: boolean;
  activeLockReason: string | null;
  repository: RepoObject;
  resourcePath: string;
}

export interface CommentObject {
  __typename: "IssueComment";
  id: string;
  url: string;
  body: string;
  authorLogin: string;
  createdAt: string;
  updatedAt: string;
  /** Internal: what a reaction hangs off, and the repository it belongs to (0081). */
  key: string;
  commentId: string;
}

export function userConnection(logins: string[]): Record<string, unknown> {
  return {
    nodes: logins.map((login) => ({
      __typename: "User",
      id: nodeId("User", login),
      login,
      name: login,
    })),
    totalCount: logins.length,
    pageInfo: { hasNextPage: false, hasPreviousPage: false, endCursor: null, startCursor: null },
  };
}

export function labelObject(
  ctx: GraphQLContext,
  key: string,
  label: LabelRecord,
): Record<string, unknown> {
  return {
    __typename: "Label",
    id: nodeId("Label", `${key}#${label.name}`),
    name: label.name,
    description: label.description || null,
    color: label.color,
    url: `${ctx.deps.publicUrl}/${key}/labels/${encodeURIComponent(label.name)}`,
  };
}

export function labelConnection(
  ctx: GraphQLContext,
  key: string,
  labels: LabelRecord[],
  first?: number | null,
): Record<string, unknown> {
  const nodes = labels.slice(0, first ?? 100).map((label) => labelObject(ctx, key, label));
  return {
    nodes,
    totalCount: labels.length,
    pageInfo: { hasNextPage: false, hasPreviousPage: false, endCursor: null, startCursor: null },
  };
}

export function milestoneObject(ctx: GraphQLContext, key: string, milestone: MilestoneRecord) {
  return {
    __typename: "Milestone",
    id: nodeId("Milestone", `${key}#${milestone.number}`),
    number: milestone.number,
    title: milestone.title,
    description: milestone.description || null,
    dueOn: milestone.dueOn ? iso(milestone.dueOn) : null,
    state: milestone.state === "closed" ? "CLOSED" : "OPEN",
  };
}

/**
 * The board cards an issue or pull sits on (0085). Counts only in the schema's shape: a
 * card names its project and column, which is what `gh` prints for a project card.
 */
export async function projectCardsFor(
  ctx: GraphQLContext,
  key: string,
  kind: "issue" | "pull",
  number: number,
): Promise<Record<string, unknown>> {
  const repo = ctx.deps.store.repo(key);
  const projects = await repo.projects.list();
  const cards = (await repo.projectCards.list()).filter(
    (card) => card.subjectKind === kind && card.subjectNumber === number,
  );
  // 0088: an issue may also sit on an organisation board, which lives in the instance-wide
  // collections with its own group. Both kinds answer, because both are cards on a board.
  const groupCards = (await ctx.deps.store.groupProjectCards.list()).filter(
    (card) => card.repository === key && card.subjectKind === kind && card.subjectNumber === number,
  );
  const groupProjects = await ctx.deps.store.groupProjects.list();
  const nodes = [...cards, ...groupCards].flatMap((card) => {
    const project =
      projects.find((candidate) => candidate.id === card.projectId) ??
      groupProjects.find((candidate) => candidate.id === card.projectId);
    if (!project) return [];
    const column = project.columns.find((candidate) => candidate.id === card.columnId);
    if (!column) return [];
    return [
      {
        project: { name: project.name },
        column: { name: column.name },
      },
    ];
  });
  return { nodes, totalCount: nodes.length };
}

/** The GraphQL spelling of each REST content (0081). */
export const REACTION_ENUM: Record<string, string> = {
  "+1": "THUMBS_UP",
  "-1": "THUMBS_DOWN",
  laugh: "LAUGH",
  hooray: "HOORAY",
  confused: "CONFUSED",
  heart: "HEART",
  rocket: "ROCKET",
  eyes: "EYES",
};

/**
 * One `ReactionGroup` per content that somebody chose, counts only — which is what the
 * schema declares and what `gh pr view --json reactionGroups` prints.
 */
export async function reactionGroups(
  ctx: GraphQLContext,
  key: string,
  kind: "issue" | "comment",
  subjectNumber?: number,
  commentId?: string,
): Promise<Array<Record<string, unknown>>> {
  const rows = await reactionsFor(ctx.deps.store.repo(key), kind, subjectNumber ?? 0, commentId);
  const summary = summariseReactions(rows);
  return Object.entries(summary)
    .filter(([content, count]) => content !== "total_count" && count > 0)
    .map(([content, count]) => {
      const choosers = rows.filter((row) => row.content === content);
      return {
        content: REACTION_ENUM[content],
        users: { totalCount: count },
        viewerHasReacted: choosers.some((row) => row.login === ctx.claims.login),
        // The people, for the extension's `reactors(first: 10)`; the page is cut by the
        // field resolver, because the argument names the group's field and not this one.
        reactors: {
          nodes: choosers.map((row) => ({
            __typename: "User",
            id: nodeId("User", row.login),
            login: row.login,
          })),
          totalCount: choosers.length,
        },
      };
    });
}

export function commentObject(
  ctx: GraphQLContext,
  key: string,
  comment: {
    id: string;
    body: string;
    author: { login: string };
    createdAt: number;
    updatedAt: number;
    subjectNumber?: number;
  },
): CommentObject {
  return {
    __typename: "IssueComment",
    id: nodeId("IssueComment", `${key}#${comment.id}`),
    url: `${ctx.deps.publicUrl}/${key}/issues/${comment.subjectNumber ?? ""}#issuecomment-${comment.id}`,
    body: comment.body,
    authorLogin: comment.author.login,
    createdAt: iso(comment.createdAt),
    updatedAt: iso(comment.updatedAt),
    key,
    commentId: comment.id,
  };
}

export function commentConnection(
  ctx: GraphQLContext,
  key: string,
  comments: Array<{
    id: string;
    body: string;
    author: { login: string };
    createdAt: number;
    updatedAt: number;
  }>,
  args: { first?: number | null; last?: number | null },
): Record<string, unknown> {
  const total = comments.length;
  let page = comments;
  if (args.last != null) page = comments.slice(Math.max(0, total - args.last));
  else if (args.first != null) page = comments.slice(0, args.first);

  return {
    nodes: page.map((comment) => commentObject(ctx, key, comment)),
    totalCount: total,
    pageInfo: { hasNextPage: false, hasPreviousPage: false, endCursor: null, startCursor: null },
  };
}
