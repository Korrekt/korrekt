import { graphql, type GraphQLSchema } from "graphql";

import type { GraphQLContext } from "./core";

export async function executeGraphQL(
  schema: GraphQLSchema,
  input: { query: string; variables?: Record<string, unknown>; operationName?: string },
  context: GraphQLContext,
): Promise<{ data?: unknown; errors?: readonly unknown[] }> {
  return graphql({
    schema,
    source: input.query,
    variableValues: input.variables,
    operationName: input.operationName,
    contextValue: context,
  });
}
