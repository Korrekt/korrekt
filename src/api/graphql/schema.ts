import {
  buildSchema,
  graphql,
  GraphQLScalarType,
  type GraphQLField,
  type GraphQLInterfaceType,
  type GraphQLObjectType,
  type GraphQLSchema,
} from "graphql";

import type { TokenClaims } from "../../enroute/hooks/token";
import type { RepositoryMeta } from "../../store/types";
import {
  canRead,
  canWrite,
  iso,
  metaFor,
  nodeId,
  ownerOf,
  type ApiDeps,
} from "../v3/helpers";

/**
 * The GraphQL subset `gh` actually asks for.
 *
 * `gh` builds queries from Go structs, so a stubbed response is impossible
 * (D8). This schema is hand-written against GitHub's shape and grown by
 * capturing what a command sends.
 */

export interface GraphQLContext {
  deps: ApiDeps;
  claims: TokenClaims;
}

const SDL = /* GraphQL */ `
  scalar DateTime
  scalar URI
  scalar HTML
  scalar GitSSHRemote
  scalar GitObjectID

  enum RepositoryPrivacy {
    PUBLIC
    PRIVATE
  }

  enum RepositoryVisibility {
    PUBLIC
    PRIVATE
    INTERNAL
  }

  enum RepositoryOrderField {
    CREATED_AT
    UPDATED_AT
    PUSHED_AT
    NAME
  }

  enum OrderDirection {
    ASC
    DESC
  }

  enum RepositoryAffiliation {
    OWNER
    COLLABORATOR
    ORGANIZATION_MEMBER
  }

  enum RepositoryPermission {
    ADMIN
    MAINTAIN
    WRITE
    TRIAGE
    READ
  }

  input RepositoryOrder {
    field: RepositoryOrderField!
    direction: OrderDirection!
  }

  interface Node {
    id: ID!
  }

  interface RepositoryOwner {
    id: ID!
    login: String!
    avatarUrl(size: Int): URI!
    url: URI!
    resourcePath: String!
    repositories(
      first: Int
      after: String
      privacy: RepositoryPrivacy
      isFork: Boolean
      ownerAffiliations: [RepositoryAffiliation]
      orderBy: RepositoryOrder
    ): RepositoryConnection!
  }

  type User implements Node & RepositoryOwner {
    id: ID!
    login: String!
    name: String
    email: String
    avatarUrl(size: Int): URI!
    url: URI!
    resourcePath: String!
    isViewer: Boolean!
    repositories(
      first: Int
      after: String
      privacy: RepositoryPrivacy
      isFork: Boolean
      ownerAffiliations: [RepositoryAffiliation]
      orderBy: RepositoryOrder
    ): RepositoryConnection!
  }

  type Organization implements Node & RepositoryOwner {
    id: ID!
    login: String!
    name: String
    avatarUrl(size: Int): URI!
    url: URI!
    resourcePath: String!
    repositories(
      first: Int
      after: String
      privacy: RepositoryPrivacy
      isFork: Boolean
      ownerAffiliations: [RepositoryAffiliation]
      orderBy: RepositoryOrder
    ): RepositoryConnection!
  }

  type PageInfo {
    hasNextPage: Boolean!
    hasPreviousPage: Boolean!
    endCursor: String
    startCursor: String
  }

  type RepositoryConnection {
    nodes: [Repository]
    edges: [RepositoryEdge]
    totalCount: Int!
    pageInfo: PageInfo!
  }

  type RepositoryEdge {
    cursor: String!
    node: Repository
  }

  type Repository implements Node {
    id: ID!
    name: String!
    nameWithOwner: String!
    owner: RepositoryOwner!
    description: String
    isPrivate: Boolean!
    isFork: Boolean!
    isArchived: Boolean!
    isInOrganization: Boolean!
    isEmpty: Boolean!
    visibility: RepositoryVisibility!
    createdAt: DateTime!
    updatedAt: DateTime!
    pushedAt: DateTime
    url: URI!
    sshUrl: GitSSHRemote!
    resourcePath: String!
    defaultBranchRef: Ref
    viewerPermission: RepositoryPermission
    viewerCanAdminister: Boolean!
    hasIssuesEnabled: Boolean!
    hasWikiEnabled: Boolean!
    hasProjectsEnabled: Boolean!
    stargazerCount: Int!
    forkCount: Int!
    issueCount: Int!
    openIssueCount: Int!
    pullRequestCount: Int!
    openPullRequestCount: Int!
    diskUsage: Int
    primaryLanguage: Language
    licenseInfo: License
    parent: Repository
    object(expression: String!): GitObject
    ref(qualifiedName: String!): Ref
    repositoryTopics(first: Int): RepositoryTopicConnection!
  }

  type Language {
    name: String!
    color: String
  }

  type License {
    key: String!
    name: String!
    spdxId: String
  }

  interface GitObject {
    oid: GitObjectID!
    abbreviatedOid: String!
    commitUrl: URI!
    repository: Repository!
  }

  type Commit implements GitObject & Node {
    id: ID!
    oid: GitObjectID!
    abbreviatedOid: String!
    commitUrl: URI!
    repository: Repository!
    message: String!
    messageHeadline: String!
    committedDate: DateTime!
    authoredDate: DateTime!
    author: GitActor
    committer: GitActor
    tree: Tree
    parents(first: Int): CommitConnection!
  }

  type Tree implements GitObject {
    oid: GitObjectID!
    abbreviatedOid: String!
    commitUrl: URI!
    repository: Repository!
    entries: [TreeEntry!]
  }

  type TreeEntry {
    name: String!
    path: String!
    type: String!
    mode: Int!
    oid: GitObjectID
    object: GitObject
  }

  type Blob implements GitObject {
    oid: GitObjectID!
    abbreviatedOid: String!
    commitUrl: URI!
    repository: Repository!
    byteSize: Int!
    isBinary: Boolean
    isTruncated: Boolean!
    text: String
  }

  type GitActor {
    name: String
    email: String
    date: DateTime
    user: User
  }

  type Ref {
    id: ID!
    name: String!
    prefix: String!
    target: GitObject
    repository: Repository!
  }

  type CommitConnection {
    nodes: [Commit]
    totalCount: Int!
    pageInfo: PageInfo!
  }

  type RepositoryTopicConnection {
    nodes: [RepositoryTopic]
    totalCount: Int!
  }

  type RepositoryTopic {
    name: String!
  }

  type Query {
    viewer: User!
    repositoryOwner(login: String!): RepositoryOwner
    repository(owner: String!, name: String!): Repository
    node(id: ID!): Node
  }
`;

interface RepoObject {
  id: string;
  key: string;
  name: string;
  nameWithOwner: string;
  ownerLogin: string;
  description: string | null;
  isPrivate: boolean;
  isFork: boolean;
  isArchived: boolean;
  isInOrganization: boolean;
  isEmpty: boolean;
  visibility: "PUBLIC" | "PRIVATE" | "INTERNAL";
  createdAt: string;
  updatedAt: string;
  pushedAt: string | null;
  url: string;
  sshUrl: string;
  resourcePath: string;
  defaultBranch: string;
  viewerPermission: "ADMIN" | "WRITE" | "READ";
  viewerCanAdminister: boolean;
  hasIssuesEnabled: boolean;
  hasWikiEnabled: boolean;
  hasProjectsEnabled: boolean;
  stargazerCount: number;
  forkCount: number;
  issueCount: number;
  openIssueCount: number;
  pullRequestCount: number;
  openPullRequestCount: number;
  diskUsage: number;
  __typename: "Repository";
}

interface OwnerObject {
  id: string;
  login: string;
  name: string;
  email: string | null;
  url: string;
  resourcePath: string;
  isViewer: boolean;
  __typename: "User" | "Organization";
}

function cursorOf(offset: number): string {
  return new TextEncoder().encode(String(offset)).toBase64();
}

function offsetOf(cursor: string | null | undefined): number {
  if (!cursor) return 0;
  try {
    const value = Number(new TextDecoder().decode(Uint8Array.fromBase64(cursor)));
    return Number.isInteger(value) && value >= 0 ? value : 0;
  } catch {
    return 0;
  }
}

function repoObject(
  ctx: GraphQLContext,
  meta: RepositoryMeta,
  repo: { lastPush?: number; defaultBranch: string },
): RepoObject {
  const key = meta.key;
  const write = canWrite(ctx.claims, key);

  return {
    id: nodeId("Repository", key),
    key,
    name: key.split("/")[1] ?? key,
    nameWithOwner: key,
    ownerLogin: ownerOf(key),
    description: meta.description || null,
    isPrivate: meta.private,
    isFork: false,
    isArchived: meta.archived,
    isInOrganization: ownerOf(key) !== ctx.claims.login,
    isEmpty: repo.lastPush === undefined,
    visibility: meta.private ? "PRIVATE" : "PUBLIC",
    createdAt: iso(meta.createdAt),
    updatedAt: iso(meta.updatedAt),
    pushedAt: repo.lastPush ? iso(repo.lastPush) : null,
    url: `${ctx.deps.publicUrl}/${key}`,
    sshUrl: "",
    resourcePath: `/${key}`,
    defaultBranch: meta.defaultBranch,
    viewerPermission: write ? "WRITE" : "READ",
    viewerCanAdminister: write,
    hasIssuesEnabled: true,
    hasWikiEnabled: false,
    hasProjectsEnabled: false,
    stargazerCount: 0,
    forkCount: 0,
    issueCount: 0,
    openIssueCount: 0,
    pullRequestCount: 0,
    openPullRequestCount: 0,
    diskUsage: 0,
    __typename: "Repository",
  };
}

function ownerObject(ctx: GraphQLContext, login: string): OwnerObject {
  const isViewer = login === ctx.claims.login;
  const isOrganization =
    !isViewer &&
    (ctx.claims.groups.some((group) => group.startsWith(`korrekt:${login}:`)) ||
      ctx.claims.groups.includes("korrekt:admin"));

  return {
    id: nodeId(isOrganization ? "Organization" : "User", login),
    login,
    name: login,
    email: isViewer ? (ctx.claims.email ?? null) : null,
    url: `${ctx.deps.publicUrl}/${login}`,
    resourcePath: `/${login}`,
    isViewer,
    __typename: isOrganization ? "Organization" : "User",
  };
}

async function repositoryObject(
  ctx: GraphQLContext,
  owner: string,
  name: string,
): Promise<RepoObject | undefined> {
  const key = `${owner}/${name}`;
  let repo;

  try {
    repo = await ctx.deps.enroute.getRepository(key);
  } catch {
    return undefined;
  }

  const meta = metaFor(ctx.deps, key, repo, ctx.claims);
  if (!canRead(ctx.claims, key, meta)) return undefined;
  return repoObject(ctx, meta, repo);
}

async function connection(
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

    const meta = metaFor(ctx.deps, key, repo, ctx.claims);
    if (!canRead(ctx.claims, key, meta)) continue;
    if (args.privacy === "PUBLIC" && meta.private) continue;
    if (args.privacy === "PRIVATE" && !meta.private) continue;

    const object = repoObject(ctx, meta, repo);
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

function field(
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
  nodeInterface.resolveType = (value) =>
    (value as { __typename?: string }).__typename ?? undefined;

  field(schema, "Query", "viewer").resolve = (_source, _args, context) => {
    const ctx = context as GraphQLContext;
    return ownerObject(ctx, ctx.claims.login);
  };

  field(schema, "Query", "repositoryOwner").resolve = async (
    _source,
    args: { login: string },
    context,
  ) => {
    const ctx = context as GraphQLContext;
    return ownerObject(ctx, args.login);
  };

  field(schema, "Query", "repository").resolve = async (
    _source,
    args: { owner: string; name: string },
    context,
  ) => {
    return repositoryObject(context as GraphQLContext, args.owner, args.name);
  };

  field(schema, "Repository", "owner").resolve = (source, _args, context) => {
    const repo = source as RepoObject;
    return ownerObject(context as GraphQLContext, repo.ownerLogin);
  };

  field(schema, "Repository", "defaultBranchRef").resolve = (
    source,
    _args,
    context,
  ) => {
    const repo = source as RepoObject;
    const ctx = context as GraphQLContext;
    return {
      id: nodeId("Ref", `${repo.key}:${repo.defaultBranch}`),
      name: repo.defaultBranch,
      prefix: "refs/heads/",
      target: null,
      repository: repo,
    };
  };

  field(schema, "Repository", "repositoryTopics").resolve = () => ({
    nodes: [],
    totalCount: 0,
  });

  for (const ownerType of ["User", "Organization"]) {
    const repoField = field(schema, ownerType, "repositories");
    repoField.resolve = async (
      source,
      args: { first?: number; after?: string; privacy?: "PUBLIC" | "PRIVATE"; orderBy?: { field: string; direction: string } },
      context,
    ) => {
      const owner = source as OwnerObject;
      return connection(context as GraphQLContext, owner.login, args);
    };
  }

  return schema;
}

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
