import { type GraphQLResolveInfo } from "graphql";

import { type EnrouteCommit, type FileChange } from "../../../../enroute/api/objects";
import { commitMessage, iso, nodeId, readCommit, resolveRef } from "../../../v3/helpers";
import { type GraphQLContext } from "../core";
import { type PullObject } from "./pull";
import { type RepoObject } from "./repository";

export interface GitActorObject {
  __typename: "GitActor";
  name: string | null;
  email: string | null;
  date: string;
  /** What `GitActor.user` resolves, in the same way REST's `author` is derived. */
  login: string | null;
}

/** A `Commit` whose every non-nullable field is already read: nothing here is a placeholder. */
export interface CommitObject {
  __typename: "Commit";
  id: string;
  key: string;
  oid: string;
  abbreviatedOid: string;
  commitUrl: string;
  repository: RepoObject;
  message: string;
  messageHeadline: string;
  messageBody: string | null;
  authoredDate: string;
  committedDate: string;
  author: GitActorObject;
  committer: GitActorObject;
  treeOid: string;
  parentIds: string[];
}

export interface TreeObject {
  __typename: "Tree";
  oid: string;
  abbreviatedOid: string;
  commitUrl: string;
  repository: RepoObject;
  treeId: string;
}

export function loginFromEmail(email: string): string | null {
  const local = email.split("@")[0];
  return local ? local : null;
}

export function gitActor(identity: {
  name: string;
  email: string;
  timestamp?: number;
}): GitActorObject {
  return {
    __typename: "GitActor",
    name: identity.name || null,
    email: identity.email || null,
    // Git records both dates with every commit; the epoch is only reachable for a hand-built
    // object, and `iso` is what REST prints for the same missing timestamp.
    date: iso(identity.timestamp),
    login: loginFromEmail(identity.email),
  };
}

export function commitUrlFor(repo: RepoObject, oid: string): string {
  return `${repo.url}/commit/${oid}`;
}

export function commitObject(repo: RepoObject, commit: EnrouteCommit): CommitObject {
  return {
    __typename: "Commit",
    id: nodeId("Commit", commit.id),
    // Read by `Commit.statusCheckRollup`, which needs the repository's checks by key.
    key: repo.key,
    oid: commit.id,
    abbreviatedOid: commit.id.slice(0, 7),
    commitUrl: commitUrlFor(repo, commit.id),
    repository: repo,
    message: commitMessage(commit),
    messageHeadline: commit.summary,
    messageBody: commit.body ? commit.body : null,
    authoredDate: iso(commit.author.timestamp),
    committedDate: iso(commit.committer.timestamp),
    author: gitActor(commit.author),
    committer: gitActor(commit.committer),
    treeOid: commit.treeId,
    parentIds: commit.parentIds,
  };
}

/**
 * One commit by id, or nothing.
 *
 * `Commit.message` is `String!`, so a `Commit` may only exist once its message has been read;
 * every caller that cannot read one answers null (or omits the node) rather than sending an
 * object that would fail the whole query on a non-nullable field.
 */
export async function readCommitObject(
  ctx: GraphQLContext,
  repo: RepoObject,
  sha: string,
): Promise<CommitObject | undefined> {
  if (!/^[0-9a-f]{40}$|^[0-9a-f]{64}$/.test(sha)) return undefined;
  try {
    const commit = await readCommit(ctx.deps, repo.key, sha);
    return commit ? commitObject(repo, commit) : undefined;
  } catch {
    return undefined;
  }
}

/** How far a pull's commit walk reads: the same three pages of a hundred as REST. */
export const PULL_COMMIT_PAGE = 100;
export const PULL_COMMIT_PAGES = 3;

/**
 * Whether the connection's selection actually asks for rows.
 *
 * `gh` asks for `commits { totalCount }` in some queries and `commits(first: 1) { nodes }`
 * in others. When the record already carries the count, the first kind must not pay for a
 * walk; this is what tells the resolver which kind it is answering.
 */
export function connectionWantsNodes(info: GraphQLResolveInfo | undefined): boolean {
  if (!info) return true;
  return info.fieldNodes.some((node) =>
    (node.selectionSet?.selections ?? []).some(
      (selection) =>
        selection.kind === "Field" &&
        (selection.name.value === "nodes" || selection.name.value === "edges"),
    ),
  );
}

/**
 * The commits a pull's head has that its base lacks, head first.
 *
 * `stopAfter` bounds what is read, never the total: when the record already knows the
 * count the walk may end at the newest page the caller asked for. Without a stored count
 * the caller must let it reach the base, because then the walk *is* the count.
 */
export async function walkPullCommits(
  ctx: GraphQLContext,
  pull: PullObject,
  stopAfter?: number,
): Promise<EnrouteCommit[]> {
  const bases = await ctx.deps.enroute.findMergeBases(
    pull.repository.key,
    pull.headSha,
    pull.baseSha,
  );
  const base = bases.baseCommitIds[0] ?? pull.baseSha;
  const walked: EnrouteCommit[] = [];
  let token = "";
  for (let page = 0; page < PULL_COMMIT_PAGES; page++) {
    const result = await ctx.deps.enroute.listCommits(pull.repository.key, pull.headSha, {
      limit: PULL_COMMIT_PAGE,
      pageToken: token,
    });
    for (const commit of result.commits) {
      if (commit.id === base) return walked;
      walked.push(commit);
      if (stopAfter !== undefined && walked.length >= stopAfter) return walked;
    }
    token = result.nextPageToken;
    if (!token) return walked;
  }
  return walked;
}

export function treeObject(repo: RepoObject, treeId: string, commitOid: string): TreeObject {
  return {
    __typename: "Tree",
    oid: treeId,
    abbreviatedOid: treeId.slice(0, 7),
    commitUrl: commitUrlFor(repo, commitOid),
    repository: repo,
    treeId,
  };
}

/**
 * The change kind `DiffCommit` states: it names the old and the new object id per path and
 * nothing else, so a path with no old id is an addition, one with no new id a deletion, and
 * everything else a modification. A rename is therefore a deletion plus an addition, which
 * is what the diff says; `RENAMED` and `COPIED` are never produced rather than guessed.
 */
export function changeTypeOf(change: FileChange): "ADDED" | "MODIFIED" | "DELETED" {
  if (!change.oldObjectId) return "ADDED";
  if (!change.newObjectId) return "DELETED";
  return "MODIFIED";
}

/**
 * `Repository.object(expression)`, in the vocabulary GitHub's revision expressions use.
 *
 * The substrate exposes refs, commits and trees, and no `rev-parse`: a branch or tag name, a
 * full object id, `HEAD` and the `^{tree}` peel are answerable, and an abbreviated object id
 * is not (Enroute rejects one), so it answers null instead of a scan of every ref.
 */
export async function resolveExpression(
  ctx: GraphQLContext,
  repo: RepoObject,
  expression: string,
): Promise<CommitObject | TreeObject | undefined> {
  let wanted = expression.trim();
  if (wanted === "") return undefined;

  let peelTree = false;
  if (wanted.endsWith("^{tree}")) {
    wanted = wanted.slice(0, -"^{tree}".length);
    peelTree = true;
  } else if (wanted.endsWith("^{commit}")) {
    wanted = wanted.slice(0, -"^{commit}".length);
  } else if (wanted.includes("^") || wanted.includes("~")) {
    // `main~2` and `main^` name a commit the substrate has no call for. Ancestry is
    // answered by `ListCommits`, but only from a tip, and walking it would invent a
    // resolution the client did not ask this forge to perform.
    return undefined;
  }

  if (wanted === "HEAD" || wanted === "@") wanted = repo.defaultBranch;
  else if (wanted.startsWith("refs/heads/")) wanted = wanted.slice("refs/heads/".length);
  else if (wanted.startsWith("refs/tags/")) wanted = wanted.slice("refs/tags/".length);

  // The same resolution REST uses for `/commits/:ref` and `/git/trees/:sha`: a branch or
  // tag name, or a full object id. Somebody else's `rev-parse` is not re-implemented here.
  const resolved = await resolveRef(ctx.deps, repo.key, wanted);
  if (!resolved) return undefined;

  const commit = await readCommitObject(ctx, repo, resolved.sha);
  if (!commit) return undefined;
  return peelTree ? treeObject(repo, commit.treeOid, commit.oid) : commit;
}
