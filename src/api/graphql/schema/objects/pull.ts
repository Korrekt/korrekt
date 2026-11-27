import { type PullRecord } from "../../../../store/types";
import { iso, nodeId, ownerOf } from "../../../v3/helpers";
import { mergeability, type MergeabilityStatus } from "../../../v3/pulls";
import { type GraphQLContext } from "../core";
import { repoObject, type RepoObject } from "./repository";

export interface PullObject {
  __typename: "PullRequest";
  id: string;
  key: string;
  number: number;
  title: string;
  body: string;
  url: string;
  state: "OPEN" | "CLOSED" | "MERGED";
  createdAt: string;
  updatedAt: string;
  closedAt: string | null;
  mergedAt: string | null;
  mergedByLogin?: string;
  mergeCommitOid?: string;
  isDraft: boolean;
  merged: boolean;
  isCrossRepository: boolean;
  /** The owner of the repository the head branch is in. */
  headRepositoryOwnerLogin: string;
  /** The head's repository, when it is not this one; absent means "a branch here". */
  headRepository?: RepoObject;
  maintainerCanModify: boolean;
  additions: number;
  deletions: number;
  changedFiles: number;
  /** Commits the base lacks, when the head-move measured it; absent means "not counted". */
  commitCount?: number;
  mergeable: "MERGEABLE" | "CONFLICTING" | "UNKNOWN";
  mergeStateStatus: string;
  reviewDecision: string | null;
  authorLogin: string;
  baseRefName: string;
  headRefName: string;
  headSha: string;
  baseSha: string;
  headRefOid: string;
  baseRefOid: string;
  repository: RepoObject;
  resourcePath: string;
}

export async function pullObject(
  ctx: GraphQLContext,
  repo: RepoObject,
  pull: PullRecord,
): Promise<PullObject> {
  const headKey = pull.headRepo ?? repo.key;
  const headMeta = pull.headRepo ? await ctx.deps.store.repositories.get(pull.headRepo) : undefined;

  // `pullObject` is synchronous and runs for every row of a list, so it cannot diff: the
  // numbers come from the record, and only when they were measured for these exact tips. A
  // push or a retarget changes a sha and the size reads as zero until the next single read
  // fills it in — which is the REST route's job, not a list's.
  const stats =
    pull.stats && pull.stats.headSha === pull.headSha && pull.stats.baseSha === pull.baseSha
      ? pull.stats
      : undefined;

  return {
    __typename: "PullRequest",
    id: nodeId("PullRequest", `${repo.key}#${pull.number}`),
    key: repo.key,
    number: pull.number,
    title: pull.title,
    body: pull.body,
    url: `${ctx.deps.publicUrl}/${repo.key}/pull/${pull.number}`,
    state: pull.state === "merged" ? "MERGED" : pull.state === "closed" ? "CLOSED" : "OPEN",
    createdAt: iso(pull.createdAt),
    updatedAt: iso(pull.updatedAt),
    closedAt: pull.closedAt ? iso(pull.closedAt) : null,
    mergedAt: pull.mergedAt ? iso(pull.mergedAt) : null,
    ...(pull.mergedBy ? { mergedByLogin: pull.mergedBy.login } : {}),
    ...(pull.mergeCommit ? { mergeCommitOid: pull.mergeCommit } : {}),
    isDraft: pull.draft,
    merged: pull.state === "merged",
    isCrossRepository: headKey !== repo.key,
    headRepositoryOwnerLogin: ownerOf(headKey),
    // Built from the record rather than fetched: `pullObject` is synchronous and is called for
    // every row of a list. `lastPush` is the pull's own update, which is the last moment the
    // head repository is known to have been pushed.
    ...(headMeta
      ? {
          headRepository: await repoObject(ctx, headMeta, {
            defaultBranch: headMeta.defaultBranch,
            lastPush: Math.floor(pull.updatedAt),
          }),
        }
      : {}),
    maintainerCanModify: false,
    additions: stats?.additions ?? 0,
    deletions: stats?.deletions ?? 0,
    changedFiles: stats?.changedFiles ?? 0,
    ...(stats?.commits !== undefined ? { commitCount: stats.commits } : {}),
    // Per-row defaults only. `mergeable` needs the substrate, and `mergeStateStatus` needs the
    // gate, so a list row answers the one thing the record knows: a draft is a draft. The
    // single-pull resolver (`mergeState`) replaces both with the real answer.
    mergeable: "UNKNOWN",
    mergeStateStatus: pull.state === "open" && pull.draft ? "DRAFT" : "UNKNOWN",
    reviewDecision: null,
    authorLogin: pull.author.login,
    baseRefName: pull.baseRef,
    headRefName: pull.headRef,
    headSha: pull.headSha,
    baseSha: pull.baseSha,
    headRefOid: pull.headSha,
    baseRefOid: pull.baseSha,
    repository: repo,
    resourcePath: `/${repo.key}/pull/${pull.number}`,
  };
}

export async function branchShaFor(
  ctx: GraphQLContext,
  key: string,
  branch: string,
): Promise<string | undefined> {
  const { refs } = await ctx.deps.enroute.listRefs(key, [`refs/heads/${branch}`]);
  return refs.find((ref) => ref.name === `refs/heads/${branch}`)?.objectId;
}

export const UNKNOWN_MERGE_STATE = { mergeable: "UNKNOWN", mergeStateStatus: "UNKNOWN" } as const;

/**
 * `mergeable` and `mergeStateStatus` for one pull, in GitHub's vocabulary.
 *
 * This belongs to a single-pull read and never to a list row: the answer costs `ListRefs`,
 * `IsAncestor` and the merge gate's own store reads, while `pullObject` runs once per row of
 * `pullRequests(first: 50)` and once per search hit. A list says only what the record already
 * knows (`mergeStateStatus: DRAFT`), and `gh pr view` gets the real answer.
 *
 * The gate itself is reused, not re-derived (D41): a second implementation of "may this
 * merge" is exactly the drift the single-gate decision exists to prevent.
 *
 * `CONFLICTING` and `DIRTY` are never answered, and that is deliberate. Enroute exposes a
 * two-tree diff, which "reports what is between two commits and holds no opinion about how
 * they are related"; it offers no merge-tree judgement, and D21's merge replays the head's
 * tree instead of running a three-way merge. Telling a conflicted pull from a clean one would
 * take object reads and a merge algorithm in Korrekt. A guess dressed as a fact is worse than
 * `UNKNOWN`, so neither value is produced.
 */
export async function mergeState(
  ctx: GraphQLContext,
  repo: RepoObject,
  pull: PullRecord,
): Promise<{
  mergeable: "MERGEABLE" | "CONFLICTING" | "UNKNOWN";
  mergeStateStatus: string;
  reviewDecision: string | null;
}> {
  // A closed or merged pull has no merge state, and says so rather than guessing one.
  if (pull.state !== "open") return { ...UNKNOWN_MERGE_STATE, reviewDecision: null };

  let status: MergeabilityStatus;
  try {
    status = await mergeability(ctx.deps, repo.key, ctx.deps.store.repo(repo.key), pull);
  } catch {
    // "I cannot check" is `UNKNOWN`, not a state the read never saw.
    return { ...UNKNOWN_MERGE_STATE, reviewDecision: null };
  }

  // The gate answers "behind" before it answers anything about policy, so an up-to-date head
  // is one of these reasons only. For those the merge is the squash replay of the head's tree
  // (D21): it cannot conflict, which is what makes `MERGEABLE` a fact here rather than a hope.
  const upToDate =
    status.reason === "clean" ||
    status.reason === "hold" ||
    status.reason === "approvals" ||
    status.reason === "threads" ||
    status.reason === "checks-failing" ||
    status.reason === "checks-pending";
  const mergeable = upToDate ? ("MERGEABLE" as const) : ("UNKNOWN" as const);
  const reviewDecision = status.reviewDecision;

  // A draft cannot be merged at all, so no other state decides it.
  if (pull.draft) return { mergeable, mergeStateStatus: "DRAFT", reviewDecision };

  // Whether updating a behind branch would conflict is the update's answer, which happens
  // outside this forge: the state is certain, the eventual mergeability is not.
  if (status.reason === "behind") {
    return { mergeable: "UNKNOWN", mergeStateStatus: "BEHIND", reviewDecision };
  }
  // A head in another repository, or a base branch that is gone: the objects a merge needs
  // are not all here, so neither field has an answer.
  if (!upToDate) return { ...UNKNOWN_MERGE_STATE, reviewDecision };

  return {
    mergeable,
    mergeStateStatus:
      status.reason === "checks-failing"
        ? "UNSTABLE"
        : status.reason === "clean"
          ? "CLEAN"
          : "BLOCKED",
    reviewDecision,
  };
}
