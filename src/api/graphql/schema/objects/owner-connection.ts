import { visibilityOf } from "../../../../store/types";
import { canRead, metaFor, ownerOf } from "../../../v3/helpers";
import { contextAccess, cursorOf, offsetOf, type GraphQLContext } from "../core";
import { repoObject, type RepoObject } from "./repository";

export async function connection(
  ctx: GraphQLContext,
  owner: string,
  args: {
    first?: number | null;
    after?: string | null;
    privacy?: "PUBLIC" | "PRIVATE" | null;
    orderBy?: { field: string; direction: string } | null;
  },
): Promise<Record<string, unknown>> {
  const first = Math.min(100, Math.max(1, args.first ?? 30));
  const offset = offsetOf(args.after);

  const items: Array<{ repo: RepoObject; sortKey: string | number }> = [];

  for (const key of ctx.deps.registry.keys()) {
    if (ownerOf(key) !== owner) continue;

    let repo;
    try {
      repo = await ctx.deps.enroute.getRepository(key);
    } catch {
      continue;
    }

    const meta = await metaFor(ctx.deps, key, repo, ctx.claims);
    if (!canRead(await contextAccess(ctx), key, meta)) continue;
    // GraphQL's enum has two values; the ladder folds into it here, not in the store.
    const state = visibilityOf(meta);
    if (args.privacy === "PUBLIC" && state !== "public") continue;
    if (args.privacy === "PRIVATE" && state === "public") continue;

    const object = await repoObject(ctx, meta, repo);
    const field = args.orderBy?.field ?? "PUSHED_AT";
    const sortKey =
      field === "NAME"
        ? key
        : field === "CREATED_AT"
          ? meta.createdAt
          : field === "UPDATED_AT"
            ? meta.updatedAt
            : (repo.lastPush ?? meta.updatedAt);

    items.push({ repo: object, sortKey });
  }

  const direction = args.orderBy?.direction === "ASC" ? 1 : -1;
  items.sort((left, right) =>
    left.sortKey < right.sortKey ? -direction : left.sortKey > right.sortKey ? direction : 0,
  );

  const page = items.slice(offset, offset + first);
  const hasNextPage = offset + first < items.length;

  return {
    nodes: page.map((item) => item.repo),
    edges: page.map((item, index) => ({
      cursor: cursorOf(offset + index),
      node: item.repo,
    })),
    totalCount: items.length,
    pageInfo: {
      hasNextPage,
      hasPreviousPage: offset > 0,
      endCursor: page.length > 0 ? cursorOf(offset + page.length) : null,
      startCursor: page.length > 0 ? cursorOf(offset) : null,
    },
  };
}
