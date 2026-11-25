import { type GraphQLSchema } from "graphql";

import { createRepositoryRecord } from "../../v3/repos";
import { contextAccess, field, type GraphQLContext } from "./core";
import { loginFromOwnerId, repoObject } from "./objects/repository";

export function registerRepositoryMutations(schema: GraphQLSchema): void {
  /**
   * `gh repo create` (captured 2.45.0): one mutation, an owner node id and a visibility.
   *
   * The rule set lives in `createRepositoryRecord`, the same function `POST /user/repos`
   * calls: a second implementation here would be a second place for the audit record,
   * the bootstrapped protection rule and the registry note to fall out of step.
   */
  field(schema, "Mutation", "createRepository").resolve = async (
    _source,
    args: { input: Record<string, any> },
    context,
  ) => {
    const ctx = context as GraphQLContext;
    const input = args.input;
    // `ownerId` is the node id `gh` read from the owner lookup; an absent one means the
    // caller's own account, which is what `POST /user/repos` implies the same way.
    const owner = loginFromOwnerId(input.ownerId) ?? ctx.claims.login;
    const outcome = await createRepositoryRecord(ctx.deps, {
      owner,
      body: {
        name: input.name,
        description: typeof input.description === "string" ? input.description : "",
        // INTERNAL has no separate level on this substrate (the documented divergence):
        // it is a private repository, not a public one wearing a fourth word.
        private: input.visibility !== "PUBLIC",
      },
      claims: ctx.claims,
      access: await contextAccess(ctx),
      // A GraphQL request has headers, but this resolver is handed none: absent beats a
      // guessed address in an audit record.
      audit: {},
    });
    if (!outcome.ok) throw new Error(outcome.message);
    return {
      repository: await repoObject(ctx, outcome.meta, outcome.repo),
      clientMutationId: input.clientMutationId ?? null,
    };
  };
}
