import { canAdminister } from "../../../../policy/access";
import { visibilityOf, type ReleaseRecord, type RepositoryMeta } from "../../../../store/types";
import { canRead, canWrite, iso, metaFor, nodeId, numericId, ownerOf } from "../../../v3/helpers";
import { contextAccess, decodeNode, type GraphQLContext } from "../core";

export interface RepoObject {
  id: string;
  key: string;
  name: string;
  nameWithOwner: string;
  ownerLogin: string;
  description: string | null;
  homepageUrl: string | null;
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
  mergeCommitAllowed: boolean;
  rebaseMergeAllowed: boolean;
  squashMergeAllowed: boolean;
  deleteBranchOnMerge: boolean;
  __typename: "Repository";
}

export interface OwnerObject {
  id: string;
  login: string;
  name: string;
  email: string | null;
  url: string;
  resourcePath: string;
  isViewer: boolean;
  __typename: "User" | "Organization";
}

export function releaseObject(
  ctx: GraphQLContext,
  repo: RepoObject,
  release: ReleaseRecord,
  isLatest = false,
): Record<string, unknown> {
  return {
    __typename: "Release",
    id: nodeId("Release", `${repo.key}:${release.tagName}`),
    databaseId: numericId(`release:${repo.key}:${release.tagName}`),
    tagName: release.tagName,
    name: release.name || null,
    description: release.body || null,
    isDraft: release.draft,
    isPrerelease: release.prerelease,
    isLatest,
    createdAt: iso(release.createdAt),
    publishedAt: release.publishedAt ? iso(release.publishedAt) : null,
    url: `${ctx.deps.publicUrl}/${repo.key}/releases/tag/${release.tagName}`,
  };
}

export async function repoObject(
  ctx: GraphQLContext,
  meta: RepositoryMeta,
  repo: { lastPush?: number; defaultBranch: string },
): Promise<RepoObject> {
  const key = meta.key;
  const access = await contextAccess(ctx);
  const write = canWrite(access, key);
  // The same two answers REST puts in `permissions.push` and `permissions.admin` (0005),
  // from the one evaluator (D36). Reporting write as ADMIN told `gh` and every editor that
  // a collaborator could administer the repository.
  const administer = canAdminister(access, key);
  // Counts come from the projection, as in REST: one writer (D7), nothing to cache.
  const bucket = ctx.deps.store.repo(key);
  const issues = await bucket.issues.list();
  const pulls = await bucket.pulls.list();

  return {
    id: nodeId("Repository", key),
    key,
    name: key.split("/")[1] ?? key,
    nameWithOwner: key,
    ownerLogin: ownerOf(key),
    description: meta.description || null,
    homepageUrl: meta.homepage || null,
    isPrivate: visibilityOf(meta) !== "public",
    // No fork network (0049): the field is part of the schema `gh` asks for, so it answers
    // false rather than disappearing.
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
    viewerPermission: administer ? "ADMIN" : write ? "WRITE" : "READ",
    viewerCanAdminister: administer,
    hasIssuesEnabled: true,
    hasWikiEnabled: false,
    hasProjectsEnabled: false,
    stargazerCount: (await bucket.stars.list()).length,
    forkCount: 0,
    issueCount: issues.length,
    openIssueCount: issues.filter((issue) => issue.state === "open").length,
    pullRequestCount: pulls.length,
    openPullRequestCount: pulls.filter((pull) => pull.state === "open").length,
    diskUsage: 0,
    mergeCommitAllowed: false,
    rebaseMergeAllowed: false,
    squashMergeAllowed: true,
    deleteBranchOnMerge: false,
    __typename: "Repository",
  };
}

/** The login behind a `User`/`Organization` node id, or `undefined` when it is neither. */
export function loginFromOwnerId(id: unknown): string | undefined {
  if (typeof id !== "string" || id === "") return undefined;
  try {
    const text = new TextDecoder().decode(Uint8Array.fromBase64(id));
    for (const kind of ["User", "Organization"]) {
      if (text.startsWith(kind) && text.length > kind.length) return text.slice(kind.length);
    }
  } catch {
    // Not the encoding this forge issues; the caller's own login is the right fallback.
  }
  return undefined;
}

export function ownerObject(ctx: GraphQLContext, login: string): OwnerObject {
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

export async function repositoryObject(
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

  const meta = await metaFor(ctx.deps, key, repo, ctx.claims);
  if (!canRead(await contextAccess(ctx), key, meta)) return undefined;
  return repoObject(ctx, meta, repo);
}

export async function repositoryFromNode(
  ctx: GraphQLContext,
  id: string,
): Promise<RepoObject | undefined> {
  const decoded = decodeNode(id);
  if (decoded?.kind !== "Repository") return undefined;
  const [owner, name] = decoded.rest.split("/");
  if (!owner || !name) return undefined;
  return repositoryObject(ctx, owner, name);
}
