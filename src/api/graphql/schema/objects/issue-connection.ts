import { type IssueRecord, type RepoStore } from "../../../../store/types";
import { iso, nodeId } from "../../../v3/helpers";
import { cursorOf, field, offsetOf, type GraphQLContext } from "../core";
import { mentionedLogins } from "../search";
import { type IssueObject } from "./issue";
import { type RepoObject } from "./repository";

export async function issueObject(
  ctx: GraphQLContext,
  repo: RepoObject,
  issue: IssueRecord,
  storeRepo: RepoStore,
): Promise<IssueObject> {
  const labels = await Promise.all(
    issue.labels.map(async (name) => {
      const stored = await storeRepo.labels.get(name);
      return stored ?? { id: name, name, color: "ededed", description: "", version: 1 };
    }),
  );

  return {
    __typename: "Issue",
    id: nodeId("Issue", `${repo.key}#${issue.number}`),
    key: repo.key,
    number: issue.number,
    title: issue.title,
    body: issue.body,
    url: `${ctx.deps.publicUrl}/${repo.key}/issues/${issue.number}`,
    state: issue.state === "closed" ? "CLOSED" : "OPEN",
    stateReason: null,
    status: issue.status ? issue.status.toUpperCase() : null,
    createdAt: iso(issue.createdAt),
    updatedAt: iso(issue.updatedAt),
    closedAt: issue.closedAt ? iso(issue.closedAt) : null,
    authorLogin: issue.author.login,
    labels,
    assignees: issue.assignees,
    ...(issue.milestone !== undefined ? { milestoneNumber: issue.milestone } : {}),
    locked: issue.locked,
    activeLockReason: null,
    repository: repo,
    resourcePath: `/${repo.key}/issues/${issue.number}`,
  };
}

export async function issueConnection(
  ctx: GraphQLContext,
  repo: RepoObject,
  args: {
    first?: number | null;
    after?: string | null;
    orderBy?: { field: string; direction: string } | null;
    states?: Array<"OPEN" | "CLOSED"> | null;
    filterBy?: {
      assignee?: string | null;
      createdBy?: string | null;
      mentioned?: string | null;
      milestone?: string | null;
      since?: string | null;
      states?: Array<"OPEN" | "CLOSED"> | null;
    } | null;
  },
): Promise<Record<string, unknown>> {
  const storeRepo = ctx.deps.store.repo(repo.key);
  const first = Math.min(100, Math.max(1, args.first ?? 30));
  const offset = offsetOf(args.after);
  let items = await storeRepo.issues.list();

  if (args.states && args.states.length > 0) {
    const states = new Set(args.states.map((state) => (state === "CLOSED" ? "closed" : "open")));
    items = items.filter((issue) => states.has(issue.state));
  }
  if (args.filterBy?.assignee) {
    items = items.filter((issue) => issue.assignees.includes(args.filterBy?.assignee ?? ""));
  }
  const filterStates = args.filterBy?.states ?? args.states;
  if (filterStates && filterStates.length > 0) {
    const states = new Set(filterStates.map((state) => (state === "CLOSED" ? "closed" : "open")));
    items = items.filter((issue) => states.has(issue.state));
  }
  if (args.filterBy?.createdBy) {
    items = items.filter((issue) => issue.author.login === args.filterBy?.createdBy);
  }
  if (args.filterBy?.mentioned) {
    // What a mention is, is already decided once in the search parser: the body and the
    // thread, never the author's own words (D27's subject shape).
    const login = args.filterBy.mentioned.toLowerCase();
    items = items.filter((issue) => {
      if (issue.author.login.toLowerCase() === login) return false;
      return mentionedLogins(issue.body).some((name) => name.toLowerCase() === login);
    });
  }
  if (args.filterBy?.milestone) {
    const number = Number(args.filterBy.milestone);
    items = items.filter((issue) =>
      args.filterBy?.milestone === "none"
        ? issue.milestone === undefined
        : issue.milestone === number,
    );
  }
  if (args.filterBy?.since) {
    const since = Math.floor(new Date(args.filterBy.since).getTime() / 1000);
    items = items.filter((issue) => issue.updatedAt >= since);
  }

  const fieldName = args.orderBy?.field ?? "CREATED_AT";
  const direction = args.orderBy?.direction === "ASC" ? 1 : -1;
  items.sort((left, right) => {
    const key =
      fieldName === "UPDATED_AT"
        ? left.updatedAt - right.updatedAt
        : fieldName === "COMMENTS"
          ? left.commentCount - right.commentCount
          : left.createdAt - right.createdAt;
    return key === 0 ? 0 : key > 0 ? direction : -direction;
  });

  const page = items.slice(offset, offset + first);
  const hasNextPage = offset + first < items.length;

  return {
    nodes: await Promise.all(page.map((issue) => issueObject(ctx, repo, issue, storeRepo))),
    edges: await Promise.all(
      page.map(async (issue, index) => ({
        cursor: cursorOf(offset + index),
        node: await issueObject(ctx, repo, issue, storeRepo),
      })),
    ),
    totalCount: items.length,
    pageInfo: {
      hasNextPage,
      hasPreviousPage: offset > 0,
      endCursor: page.length > 0 ? cursorOf(offset + page.length) : null,
      startCursor: page.length > 0 ? cursorOf(offset) : null,
    },
  };
}
