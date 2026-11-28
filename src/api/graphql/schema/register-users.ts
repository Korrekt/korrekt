import { type GraphQLSchema } from "graphql";

import { avatarUrl } from "../../v3/helpers";
import { field, offsetOf, type GraphQLContext } from "./core";
import { ownerObject } from "./objects/repository";

export function registerUsers(schema: GraphQLSchema): void {
  field(schema, "Query", "user").resolve = (source, args: { login: string }, context) => {
    const ctx = context as GraphQLContext;
    return ownerObject(ctx, String(args.login ?? ""));
  };

  // The pull-request extension reads `author { avatarUrl }` beside every comment, so the
  // field has to answer rather than relying on the object carrying one — on both account
  // types, because a comment's author is typed as `Actor` and may be either.
  for (const type of ["User", "Organization"]) {
    field(schema, type, "avatarUrl").resolve = (source, _args, context) =>
      avatarUrl((context as GraphQLContext).deps, (source as { login: string }).login);
  }

  field(schema, "User", "organizations").resolve = async (
    source,
    args: { first?: number | null; after?: string | null },
    context,
  ) => {
    const ctx = context as GraphQLContext;
    const login = (source as { login: string }).login;
    // The groups this person is recorded in, plus the namespaces their claims name — the
    // same two sources `gh org list`'s REST half reads, so the two agree (D25, D32).
    const recorded = (await ctx.deps.store.groups.list())
      .filter((group) => (group.members ?? []).includes(login))
      .map((group) => group.key);
    const claimed = ctx.claims.groups
      .map((claim) => /^korrekt:([^:]+)/.exec(claim)?.[1] ?? "")
      .filter((key) => key !== "");
    const keys = [...new Set([...recorded, ...claimed])].sort();

    const first = Math.min(100, Math.max(1, args.first ?? 30));
    const offset = offsetOf(args.after);
    const page = keys.slice(offset, offset + first);
    return {
      nodes: page.map((key) => ({ ...ownerObject(ctx, key), __typename: "Organization" })),
      totalCount: keys.length,
      pageInfo: {
        hasNextPage: offset + first < keys.length,
        hasPreviousPage: offset > 0,
        endCursor: page.length === first ? String(offset + first) : null,
        startCursor: offset > 0 ? String(offset) : null,
      },
    };
  };
}
