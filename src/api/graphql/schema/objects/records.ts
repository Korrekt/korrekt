import { ConflictError } from "../../../../store/jsonl";
import {
  type IssueRecord,
  type LabelRecord,
  type PullRecord,
  type RepoStore,
} from "../../../../store/types";
import type { AuditInput } from "../../../../lib/audit";
import { putWithAuditInput } from "../../../v3/helpers";
import { cursorOf, decodeNode, field, offsetOf, type GraphQLContext } from "../core";
import { pullObject } from "./pull";
import { repositoryObject, type RepoObject } from "./repository";

export async function findIssueAsync(
  ctx: GraphQLContext,
  id: string,
): Promise<{ key: string; repo: RepoObject; issue: IssueRecord } | undefined> {
  const decoded = decodeNode(id);
  if (decoded?.kind !== "Issue") return undefined;

  const separator = decoded.rest.lastIndexOf("#");
  if (separator === -1) return undefined;
  const key = decoded.rest.slice(0, separator);
  const number = Number(decoded.rest.slice(separator + 1));
  const [owner, name] = key.split("/");
  if (!owner || !name || !Number.isInteger(number)) return undefined;

  const repo = await repositoryObject(ctx, owner, name);
  if (!repo) return undefined;
  const issue = await ctx.deps.store.repo(key).issues.get(String(number));
  if (!issue) return undefined;
  return { key, repo, issue };
}

export async function mutateIssueRecord(
  repo: RepoStore,
  number: number,
  change: (issue: IssueRecord) => IssueRecord | Promise<IssueRecord>,
  /**
   * The audit entry the write pairs with (0013: one transaction). Absent means a plain
   * compare-and-set, which is what a change nothing audits has to pair with.
   */
  audited?: {
    deps: Pick<GraphQLContext["deps"], "store">;
    audit: (next: IssueRecord) => AuditInput | undefined;
  },
): Promise<IssueRecord | undefined> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const current = await repo.issues.get(String(number));
    if (!current) return undefined;
    const next = { ...(await change(current)), version: current.version + 1 };
    try {
      const entry = audited?.audit(next);
      return audited && entry
        ? await putWithAuditInput(audited.deps, repo.issues, next, current.version, entry)
        : await repo.issues.put(next, current.version);
    } catch (error) {
      if (error instanceof ConflictError) continue;
      throw error;
    }
  }
  throw new ConflictError(`issue ${number} kept changing`);
}

export async function labelNamesFromIds(
  ctx: GraphQLContext,
  key: string,
  ids: string[],
): Promise<string[]> {
  const repo = ctx.deps.store.repo(key);
  const names: string[] = [];
  for (const id of ids) {
    const decoded = decodeNode(id);
    if (decoded?.kind !== "Label") continue;
    const name = decoded.rest.split("#").slice(1).join("#");
    if (!name) continue;
    const existing = (await repo.labels.list()).find((label) => label.name === name);
    if (existing) names.push(existing.name);
    else {
      const label: LabelRecord = { id: name, name, color: "ededed", description: "", version: 1 };
      await repo.labels.put(label, 0);
      names.push(name);
    }
  }
  return [...new Set(names)];
}

export function loginsFromIds(ids: string[]): string[] {
  const logins: string[] = [];
  for (const id of ids) {
    const decoded = decodeNode(id);
    if (decoded?.kind === "User") logins.push(decoded.rest);
  }
  return [...new Set(logins)];
}

export function milestoneFromId(id: string | null | undefined): number | undefined {
  if (!id) return undefined;
  const decoded = decodeNode(id);
  if (decoded?.kind !== "Milestone") return undefined;
  const number = Number(decoded.rest.split("#").pop());
  return Number.isInteger(number) ? number : undefined;
}

export async function pullConnection(
  ctx: GraphQLContext,
  repo: RepoObject,
  args: {
    first?: number | null;
    after?: string | null;
    states?: Array<"OPEN" | "CLOSED" | "MERGED"> | null;
    baseRefName?: string | null;
    headRefName?: string | null;
    orderBy?: { field: string; direction: string } | null;
  },
): Promise<Record<string, unknown>> {
  const storeRepo = ctx.deps.store.repo(repo.key);
  const first = Math.min(100, Math.max(1, args.first ?? 30));
  const offset = offsetOf(args.after);
  let items = await storeRepo.pulls.list();

  if (args.states && args.states.length > 0) {
    const states = new Set(args.states);
    items = items.filter((pull) =>
      states.has(pull.state === "merged" ? "MERGED" : pull.state === "closed" ? "CLOSED" : "OPEN"),
    );
  }
  if (args.baseRefName) items = items.filter((pull) => pull.baseRef === args.baseRefName);
  if (args.headRefName) {
    // `owner:branch` is the form `gh pr list --head` takes for a head elsewhere, and the branch
    // is the part the record stores; the owner is a property of `headRepository`, not of the name.
    const wanted = args.headRefName.includes(":")
      ? args.headRefName.slice(args.headRefName.indexOf(":") + 1)
      : args.headRefName;
    items = items.filter((pull) => pull.headRef === wanted);
  }

  const direction = args.orderBy?.direction === "ASC" ? 1 : -1;
  items.sort((left, right) =>
    left.createdAt === right.createdAt
      ? 0
      : left.createdAt > right.createdAt
        ? direction
        : -direction,
  );

  const page = items.slice(offset, offset + first);
  return {
    nodes: await Promise.all(page.map((pull) => pullObject(ctx, repo, pull))),
    edges: await Promise.all(
      page.map(async (pull, index) => ({
        cursor: cursorOf(offset + index),
        node: await pullObject(ctx, repo, pull),
      })),
    ),
    totalCount: items.length,
    pageInfo: {
      hasNextPage: offset + first < items.length,
      hasPreviousPage: offset > 0,
      endCursor: page.length > 0 ? cursorOf(offset + page.length) : null,
      startCursor: page.length > 0 ? cursorOf(offset) : null,
    },
  };
}

export async function findPullAsync(
  ctx: GraphQLContext,
  id: string,
): Promise<{ key: string; repo: RepoObject; pull: PullRecord } | undefined> {
  const decoded = decodeNode(id);
  if (decoded?.kind !== "PullRequest") return undefined;
  const separator = decoded.rest.lastIndexOf("#");
  if (separator === -1) return undefined;
  const key = decoded.rest.slice(0, separator);
  const number = Number(decoded.rest.slice(separator + 1));
  const [owner, name] = key.split("/");
  if (!owner || !name || !Number.isInteger(number)) return undefined;

  const repo = await repositoryObject(ctx, owner, name);
  if (!repo) return undefined;
  const pull = await ctx.deps.store.repo(key).pulls.get(String(number));
  if (!pull) return undefined;
  return { key, repo, pull };
}

export async function mutatePullRecord(
  repo: RepoStore,
  number: number,
  change: (pull: PullRecord) => PullRecord | Promise<PullRecord>,
): Promise<PullRecord | undefined> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const current = await repo.pulls.get(String(number));
    if (!current) return undefined;
    const next = { ...(await change(current)), version: current.version + 1 };
    try {
      return await repo.pulls.put(next, current.version);
    } catch (error) {
      if (error instanceof ConflictError) continue;
      throw error;
    }
  }
  throw new ConflictError(`pull ${number} kept changing`);
}
