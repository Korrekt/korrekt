import {
  type GraphQLField,
  type GraphQLInterfaceType,
  type GraphQLObjectType,
  type GraphQLSchema,
} from "graphql";

import { type TokenClaims } from "../../../enroute/hooks/token";
import { accessFromClaims, type Access } from "../../../policy/access";
import { canWrite, type ApiDeps } from "../../v3/helpers";

export interface GraphQLContext {
  deps: ApiDeps;
  claims: TokenClaims;
  /** Resolved from the claims and the store (D36), as in REST. */
  access?: Access;
}

/** The resolver's view of access, resolved on demand when the caller did not supply it. */
export async function contextAccess(ctx: GraphQLContext): Promise<Access> {
  return ctx.access ?? accessFromClaims(ctx.deps.store, ctx.claims);
}

/** The refusal REST's `loadRepo(…, "write")` gives, in GraphQL's error channel. */
export const NO_WRITE = "You do not have write access to this repository.";

/**
 * The write gate a mutating resolver owes, mirroring REST.
 *
 * Reading the record is not permission to change it: a mutation that resolves a node and
 * writes it must ask this first, or a GraphQL caller holds a permission the REST caller
 * does not (0005).
 */
export async function requireWrite(ctx: GraphQLContext, repoKey: string): Promise<void> {
  if (!canWrite(await contextAccess(ctx), repoKey)) throw new Error(NO_WRITE);
}

export function cursorOf(offset: number): string {
  return new TextEncoder().encode(String(offset)).toBase64();
}

export function offsetOf(cursor: string | null | undefined): number {
  if (!cursor) return 0;
  try {
    const value = Number(new TextDecoder().decode(Uint8Array.fromBase64(cursor)));
    return Number.isInteger(value) && value >= 0 ? value : 0;
  } catch {
    return 0;
  }
}

export function decodeNode(id: string): { kind: string; rest: string } | undefined {
  let raw: string;
  try {
    raw = new TextDecoder().decode(Uint8Array.fromBase64(id));
  } catch {
    return undefined;
  }

  for (const kind of [
    // Longer kinds first: `PullRequestReviewThread` starts with `PullRequest`, and the
    // prefix match would otherwise decode a thread as a pull.
    "PullRequestReviewThread",
    "PullRequestReviewComment",
    "Repository",
    "IssueComment",
    "PullRequest",
    "Milestone",
    "Issue",
    "Label",
    "User",
    "Ref",
    "RepositoryTopic",
    "Team",
  ]) {
    if (raw.startsWith(kind)) return { kind, rest: raw.slice(kind.length) };
  }
  return undefined;
}

export function field(
  schema: GraphQLSchema,
  type: string,
  name: string,
): GraphQLField<unknown, unknown> {
  const object = schema.getType(type) as GraphQLObjectType | GraphQLInterfaceType | undefined;
  const fields = object?.getFields();
  const selected = fields?.[name];
  if (!selected) throw new Error(`schema has no ${type}.${name}`);
  return selected as GraphQLField<unknown, unknown>;
}
