import {
  buildSchema,
  GraphQLScalarType,
  type GraphQLInterfaceType,
  type GraphQLSchema,
  type GraphQLUnionType,
} from "graphql";

import type { OwnerObject } from "./objects/repository";
import { SDL } from "./sdl";
import { registerQuery } from "./register-query";
import { registerUsers } from "./register-users";
import { registerRepository } from "./register-repository";
import { registerRepositoryFacts } from "./register-repository-facts";
import { registerRepositoryLists } from "./register-repository-lists";
import { registerIssues } from "./register-issues";
import { registerIssueMutations } from "./register-mutations-issue";
import { registerLabelableMutations } from "./register-mutations-labelable";
import { registerRepositoryMutations } from "./register-mutations-repository";
import { registerChecks } from "./register-checks";
import { registerPulls } from "./register-pulls";
import { registerPullFields } from "./register-pull-fields";
import { registerPullMutations } from "./register-mutations-pull";
import { registerPullReviewMutations } from "./register-mutations-pull-review";
import { registerReviewThreads } from "./register-review-threads";
import { registerReviewThreadMutations } from "./register-mutations-review-thread";

/**
 * The GraphQL subset `gh` actually asks for.
 *
 * `gh` builds queries from Go structs, so a stubbed response is impossible
 * (D8). This schema is hand-written against GitHub's shape and grown by
 * capturing what a command sends.
 */
export function createGraphQLSchema(): GraphQLSchema {
  const schema = buildSchema(SDL);

  for (const scalarName of ["DateTime", "URI", "HTML", "GitSSHRemote", "GitObjectID"]) {
    const scalar = schema.getType(scalarName) as GraphQLScalarType;
    scalar.serialize = (value) => String(value);
    scalar.parseValue = (value) => value;
    scalar.parseLiteral = (node) => ("value" in node ? node.value : null);
  }

  const ownerInterface = schema.getType("RepositoryOwner") as GraphQLInterfaceType;
  ownerInterface.resolveType = (value) => (value as OwnerObject).__typename;

  const nodeInterface = schema.getType("Node") as GraphQLInterfaceType;
  nodeInterface.resolveType = (value) => (value as { __typename?: string }).__typename ?? undefined;

  // `Actor` is what a review comment's author is typed as, so the extension's User and
  // Organization fragments can both be spread on it.
  const actorInterface = schema.getType("Actor") as GraphQLInterfaceType;
  actorInterface.resolveType = (value) =>
    (value as { __typename?: string }).__typename ?? undefined;

  const reactableInterface = schema.getType("Reactable") as GraphQLInterfaceType;
  reactableInterface.resolveType = (value) =>
    (value as { __typename?: string }).__typename ?? undefined;

  const issueOrPull = schema.getType("IssueOrPullRequest") as GraphQLUnionType;
  issueOrPull.resolveType = (value) => (value as { __typename?: string }).__typename ?? undefined;

  const requestedReviewer = schema.getType("RequestedReviewer") as GraphQLUnionType;
  requestedReviewer.resolveType = (value) =>
    (value as { __typename?: string }).__typename ?? undefined;

  const lockable = schema.getType("Lockable") as GraphQLInterfaceType;
  lockable.resolveType = (value) => (value as { __typename?: string }).__typename ?? undefined;

  // `Repository.object` and `Ref.target` are the two places a caller asks for "some Git
  // object" and then a fragment; without this the interface cannot pick Commit or Tree.
  const gitObject = schema.getType("GitObject") as GraphQLInterfaceType;
  gitObject.resolveType = (value) => (value as { __typename?: string }).__typename ?? undefined;

  const checkContext = schema.getType("StatusCheckRollupContext") as GraphQLUnionType;
  checkContext.resolveType = (value) => (value as { __typename?: string }).__typename ?? undefined;

  registerQuery(schema);
  registerUsers(schema);
  registerRepository(schema);
  registerRepositoryFacts(schema);
  registerRepositoryLists(schema);
  registerIssues(schema);
  registerIssueMutations(schema);
  registerLabelableMutations(schema);
  registerRepositoryMutations(schema);
  registerChecks(schema);
  registerPulls(schema);
  registerPullFields(schema);
  registerPullMutations(schema);
  registerPullReviewMutations(schema);
  registerReviewThreads(schema);
  registerReviewThreadMutations(schema);

  return schema;
}

export type { GraphQLContext } from "./core";
export { executeGraphQL } from "./execute";
