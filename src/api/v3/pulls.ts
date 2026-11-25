import type { Hono } from "hono";

import { EnrouteError } from "../../enroute/grpc/status";
import { notify } from "../../policy/notifications";
import { pullPayload, reviewPayload } from "../../webhooks/payloads";
import { announceCommit } from "./commit-events";
import { diffText, patchText, renderChanges, sendDiff } from "./diffs";
import { unifiedDiff } from "../../lib/diff";
import { MergeRefused, approvalRefusal, squashMerge } from "../../policy/merge";
import { createPullRequestTrigger } from "../../ci/trigger";
import {
  activeReviewHolds,
  approvedReviewers,
  evaluateApprovals,
  type ApprovalRequirement,
  type ReviewHold,
} from "../../policy/approvals";
import {
  approvalStoreFor,
  chooseCapacity,
  evaluateApprovalRules,
  evaluatePullApprovals,
  isEligibleFor,
  loadTeamLookup,
  pullChangedPaths,
  FLOOR_CAPACITY,
  type RequirementState,
} from "../../policy/approval-rules";
import type { Access } from "../../policy/access";
import type { TokenClaims } from "../../enroute/hooks/token";
import { contextResults, unsatisfiedChecks } from "../../policy/checks";
import {
  acceptsContributions,
  deleteProposalBranch,
  isProposalRef,
  proposalOwner,
  proposalRef,
} from "../../policy/proposals";
import { reactionsFor, summariseReactions } from "../../store/reactions";
import { ConflictError } from "../../store/jsonl";
import { filterInSql } from "../../store/sql-collection";
import type {
  Actor,
  AuditRecord,
  IssueRecord,
  ProtectionRecord,
  PullRecord,
  PullStats,
  RecordFilter,
  RecordOrder,
  RepoStore,
  ReviewCommentRecord,
  ReviewRecord,
} from "../../store/types";
import { visibilityOf, type Visibility } from "../../store/types";
import { commitJson } from "./git-data";
import { labelJson, normaliseLabels, stringList } from "./issues";
import { log } from "../../lib/logger";
import { recordAudit } from "../../lib/audit";
import {
  accessOf,
  actorFromClaims,
  apiError,
  auditRequest,
  apiUrl,
  canRead,
  canWrite,
  computePullStats,
  forbidden,
  hasCurrentCommitCount,
  hasCurrentStats,
  htmlUrl,
  iso,
  labelLookup,
  loadRepo,
  metaFor,
  newJsonCache,
  nameOf,
  nodeId,
  numericId,
  ownerOf,
  paginate,
  pagination,
  putWithAudit,
  putWithAuditInput,
  repositoryJson,
  sendJson,
  setLink,
  storePullStats,
  unprocessable,
  userJson,
  type ApiDeps,
  type ApiEnv,
  type ApiContext,
  type JsonCache,
} from "./helpers";

async function readJson(c: ApiContext): Promise<Record<string, unknown> | undefined> {
  try {
    const value = (await c.req.json()) as unknown;
    return typeof value === "object" && value !== null
      ? (value as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

function pullNumber(c: ApiContext): number | undefined {
  const raw = (c.req.param("number") ?? "").replace(/\.(diff|patch)$/, "");
  const value = Number(raw);
  return Number.isInteger(value) && value > 0 ? value : undefined;
}

function pullSuffix(c: ApiContext): "diff" | "patch" | undefined {
  const raw = c.req.param("number") ?? "";
  if (raw.endsWith(".diff")) return "diff";
  if (raw.endsWith(".patch")) return "patch";
  const accept = c.req.header("accept") ?? "";
  if (accept.includes("vnd.github") && accept.includes("diff")) return "diff";
  if (accept.includes("vnd.github") && accept.includes("patch")) return "patch";
  return undefined;
}

function branchNameOf(ref: string): string {
  return ref.replace(/^refs\/heads\//, "");
}

/**
 * Pull size is stored, not computed per response.
 *
 * A list page holds N pull requests, and diffing each one would turn one cheap store
 * read into N gRPC diffs and blob reads. So the totals are written when the head moves
 * (`computePullStats` at creation, in the proposal policy, and by the backfill), and
 * every read, list included, answers from the store. The stored value names the head and
 * base it describes; a push or a retarget makes it stale, and the single-pull read is the
 * one place that pays to measure it again. A list never does: it answers the stored fact
 * or null, because zero would claim the pull has no changes when nobody has looked.
 *
 * `commits` is measured by the same write and answered the same way: the count of commits
 * the base lacks, or `null` when it has not been counted for these tips.
 */
async function pullJson(
  deps: ApiDeps,
  key: string,
  pull: PullRecord,
  repo: RepoStore,
  options: { cache?: JsonCache; fillStats?: boolean } = {},
): Promise<Record<string, unknown>> {
  const cache = options.cache;
  const stats = await pullStatsFor(deps, repo, key, pull, options.fillStats === true);
  // The single-pull read carries the reactions; a list row does not, because it would be
  // one pass over every reaction in the repository per page (0081).
  const reactions = options.fillStats
    ? summariseReactions(await reactionsFor(repo, "issue", pull.number))
    : undefined;
  const owner = ownerOf(key);
  const name = nameOf(key);
  // The head is a branch of this repository unless the record names another one, so the
  // label, the user and the repository object are all built from the recorded head.
  const headKey = pull.headRepo ?? key;
  const headOwner = ownerOf(headKey);
  const headName = nameOf(headKey);
  const headLabel = `${headOwner}:${pull.headRef}`;
  const url = apiUrl(deps, `/repos/${key}/pulls/${pull.number}`);

  // Labels are joined through the repository's label bucket and shaped by the same
  // helper the issue endpoints use, so `gh pr list --json labels` and `gh issue view`
  // see one shape for one label (GitHub gives the two the same semantics).
  const labelSet = await labelLookup(repo, cache);
  const labels = await Promise.all(
    (pull.labels ?? []).map(async (labelName) =>
      labelJson(
        deps,
        key,
        (labelSet ? labelSet.get(labelName) : await repo.labels.get(labelName)) ?? {
          id: labelName,
          name: labelName,
          color: "ededed",
          description: "",
          version: 1,
        },
      ),
    ),
  );

  return {
    url,
    id: numericId(`pull:${key}:${pull.number}`),
    node_id: nodeId("PullRequest", `${key}#${pull.number}`),
    html_url: htmlUrl(deps, `/${key}/pull/${pull.number}`),
    diff_url: `${url}.diff`,
    patch_url: `${url}.patch`,
    issue_url: apiUrl(deps, `/repos/${key}/issues/${pull.number}`),
    number: pull.number,
    state: pull.state === "open" ? "open" : "closed",
    locked: false,
    title: pull.title,
    user: await userJson(deps, pull.author.login, undefined, cache),
    body: pull.body,
    created_at: iso(pull.createdAt),
    updated_at: iso(pull.updatedAt),
    closed_at: pull.closedAt ? iso(pull.closedAt) : null,
    merged_at: pull.mergedAt ? iso(pull.mergedAt) : null,
    merge_commit_sha: pull.mergeCommit ?? null,
    assignee: pull.assignees?.[0]
      ? await userJson(deps, pull.assignees[0], undefined, cache)
      : null,
    assignees: await Promise.all(
      (pull.assignees ?? []).map((login) => userJson(deps, login, undefined, cache)),
    ),
    requested_reviewers: await Promise.all(
      (pull.requestedReviewers ?? []).map((login) => userJson(deps, login, undefined, cache)),
    ),
    requested_teams: (pull.requestedTeams ?? []).map((id) => {
      const slash = id.indexOf("/");
      return {
        id: 0,
        node_id: `team:${id}`,
        name: id,
        slug: id.slice(slash + 1),
        description: "",
        privacy: "closed",
        url: apiUrl(deps, `/orgs/${id.slice(0, slash)}/teams/${id.slice(slash + 1)}`),
        html_url: `${deps.publicUrl}/groups/${id}`,
        members_url: "",
        repositories_url: "",
        parent: null,
      };
    }),
    labels,
    milestone: null,
    draft: pull.draft,
    commits_url: `${url}/commits`,
    review_comments_url: `${url}/comments`,
    review_comment_url: apiUrl(deps, `/repos/${key}/pulls/comments{/number}`),
    comments_url: `${url}/comments`,
    statuses_url: apiUrl(deps, `/repos/${key}/statuses/${pull.headSha}`),
    head: {
      label: headLabel,
      ref: pull.headRef,
      sha: pull.headSha,
      user: await userJson(deps, headOwner),
      repo: {
        id: numericId(`repo:${headKey}`),
        node_id: nodeId("Repository", headKey),
        name: headName,
        full_name: headKey,
        ...(await repositoryStubVisibility(deps, headKey)),
        owner: await userJson(deps, headOwner),
        url: apiUrl(deps, `/repos/${headKey}`),
        html_url: htmlUrl(deps, `/${headKey}`),
      },
    },
    base: {
      label: `${owner}:${pull.baseRef}`,
      ref: pull.baseRef,
      sha: pull.baseSha,
      user: await userJson(deps, owner),
      repo: {
        id: numericId(`repo:${key}`),
        node_id: nodeId("Repository", key),
        name,
        full_name: key,
        ...(await repositoryStubVisibility(deps, key)),
        owner: await userJson(deps, owner),
        url: apiUrl(deps, `/repos/${key}`),
        html_url: htmlUrl(deps, `/${key}`),
      },
    },
    _links: {
      self: { href: url },
      html: { href: htmlUrl(deps, `/${key}/pull/${pull.number}`) },
      issue: { href: apiUrl(deps, `/repos/${key}/issues/${pull.number}`) },
      comments: { href: `${url}/comments` },
      review_comments: { href: `${url}/comments` },
      review_comment: { href: apiUrl(deps, `/repos/${key}/pulls/comments{/number}`) },
      commits: { href: `${url}/commits` },
      statuses: { href: apiUrl(deps, `/repos/${key}/statuses/${pull.headSha}`) },
    },
    ...(reactions ? { reactions } : {}),
    merged: pull.state === "merged",
    mergeable: pull.state === "open",
    mergeable_state: pull.state === "open" ? "clean" : "unknown",
    merged_by: pull.mergedBy ? await userJson(deps, pull.mergedBy.login) : null,
    comments: 0,
    review_comments: 0,
    maintainer_can_modify: false,
    // Stored with the size at head-move time; `null`, never `0`, when nobody has counted
    // these tips. A zero here was indistinguishable from a pull with no commits of its own.
    commits: stats?.commits ?? null,
    // `null` is the honest answer for a pull whose head/base pair has not been measured —
    // a cross-repository head can never be measured here. Zero would claim "no changes",
    // which is exactly the lie this endpoint used to print for every unopened pull.
    additions: stats ? stats.additions : null,
    deletions: stats ? stats.deletions : null,
    changed_files: stats ? stats.changedFiles : null,
  };
}

async function pullStatsFor(
  deps: ApiDeps,
  repo: RepoStore,
  key: string,
  pull: PullRecord,
  fill: boolean,
): Promise<PullStats | undefined> {
  // A record measured before counts existed has real sizes and no count. A list keeps
  // answering those sizes; only the single-pull read pays to fill the missing count.
  if (hasCurrentCommitCount(pull)) return pull.stats;
  // The safety net for records written before sizes were stored at head-move time (and
  // for a head moved by a path that is not ours to change): one diff, on the single-pull
  // read only. A list never fills, so it answers with the stored fact or null.
  if (!fill) return hasCurrentStats(pull) ? pull.stats : undefined;
  const computed = await computePullStats(deps.enroute, key, pull);
  if (!computed) return undefined;
  try {
    await storePullStats(repo, pull.number, computed);
  } catch (error) {
    // A measurement that cannot be written down is still a correct answer to this read.
    log.warn("could not store a pull request's size", {
      repo: key,
      pull: pull.number,
      error: error instanceof Error ? error.message : String(error),
    });
  }
  return computed;
}

async function findPull(repo: RepoStore, number: number): Promise<PullRecord | undefined> {
  return await repo.pulls.get(String(number));
}

/**
 * Which requirement an approval answers (0030).
 *
 * A caller may name one (`capacity`, or `approving_as` for the UI); otherwise the
 * first unmet requirement the approver is eligible for is chosen, then the floor.
 * The choice is refused when the named requirement does not apply or the person
 * cannot satisfy it, because a capacity nobody is eligible for is a silent no-op.
 */
async function reviewCapacity(
  deps: ApiDeps,
  key: string,
  pull: PullRecord,
  login: string,
  requested: string | undefined,
): Promise<{ ok: true; capacity?: string; ruleId?: string } | { ok: false; message: string }> {
  const store = approvalStoreFor(deps);
  if (!store) return { ok: true };

  const rules = await store.loadRules(key);
  const team = await loadTeamLookup(deps.store, rules);
  const satisfactions = await store.listSatisfactions(key, pull.number);
  const changed = await pullChangedPaths(deps, key, pull).catch(() => ({
    paths: [] as string[],
    truncated: true,
  }));
  const evaluation = evaluateApprovalRules({
    rules,
    changedPaths: changed.paths,
    truncated: changed.truncated,
    satisfactions,
    headSha: pull.headSha,
    team,
    viewer: login,
  });

  if (requested !== undefined) {
    const requirement = evaluation.requirements.find((candidate) => candidate.key === requested);
    if (!requirement) {
      return { ok: false, message: "That requirement does not apply to this pull request." };
    }
    if (!isEligibleFor(requirement, login, team)) {
      return {
        ok: false,
        message: `You are not eligible to approve as ${requirement.label}.`,
      };
    }
    return {
      ok: true,
      capacity: requirement.key,
      ...(requirement.ruleId ? { ruleId: requirement.ruleId } : {}),
    };
  }

  const chosen = chooseCapacity(evaluation, login, team);
  return chosen
    ? {
        ok: true,
        capacity: chosen.key,
        ...(chosen.ruleId ? { ruleId: chosen.ruleId } : {}),
      }
    : { ok: true, capacity: FLOOR_CAPACITY };
}

async function mutatePull(
  repo: RepoStore,
  number: number,
  change: (pull: PullRecord) => PullRecord,
): Promise<PullRecord | undefined> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const current = await findPull(repo, number);
    if (!current) return undefined;
    const next = { ...change(current), version: current.version + 1 };
    try {
      // Await inside the try: a conflict is a rejection, and the retry depends on it.
      return await repo.pulls.put(next, current.version);
    } catch (error) {
      if (error instanceof ConflictError) continue;
      throw error;
    }
  }
  throw new ConflictError(`pull ${number} kept changing`);
}

/**
 * A compare-and-set change that also records itself, retried as one unit.
 *
 * The audit row is built from the record the write actually produced, so a retry cannot
 * describe a version that lost the race (0038).
 */
async function mutatePullWithAudit(
  deps: ApiDeps,
  repo: RepoStore,
  key: string,
  number: number,
  change: (pull: PullRecord) => PullRecord,
  audit: (pull: PullRecord) => AuditRecord,
): Promise<PullRecord | undefined> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const current = await findPull(repo, number);
    if (!current) return undefined;
    const next = { ...change(current), version: current.version + 1 };
    try {
      const store = deps.store as {
        putWithAudit?: (
          collection: RepoStore["pulls"],
          record: PullRecord,
          expectedVersion: number | undefined,
          entry: AuditRecord,
        ) => Promise<PullRecord>;
      };
      if (store.putWithAudit) {
        return await store.putWithAudit(repo.pulls, next, current.version, audit(next));
      }
      const written = await repo.pulls.put(next, current.version);
      await recordAudit(deps.store, audit(next));
      return written;
    } catch (error) {
      if (error instanceof ConflictError) continue;
      throw error;
    }
  }
  throw new ConflictError(`pull ${number} kept changing`);
}

async function branchSha(deps: ApiDeps, key: string, branch: string): Promise<string | undefined> {
  const { refs } = await deps.enroute.listRefs(key, [`refs/heads/${branch}`]);
  return refs.find((ref) => ref.name === `refs/heads/${branch}`)?.objectId;
}

/** Where a pull request's head lives, and the commit it points at. */
export interface PullHead {
  repoKey: string;
  ref: string;
  sha: string;
}

export type PullHeadOutcome =
  { ok: true; head: PullHead } | { ok: false; status: number; message: string };

type RepositoryProbe = { ok: true; key: string } | { ok: false; status: number; message: string };

/** A repository the caller may read, or nothing — "missing" and "not yours" answer alike. */
async function probeRepository(
  deps: ApiDeps,
  claims: TokenClaims,
  access: Access,
  key: string,
): Promise<boolean> {
  if (!/^[^/\s]+\/[^/\s]+$/.test(key)) return false;

  let repo;
  try {
    repo = await deps.enroute.getRepository(key);
  } catch (error) {
    if (error instanceof EnrouteError && error.code === 5) return false;
    throw error;
  }
  return canRead(access, key, await metaFor(deps, key, repo, claims));
}

/**
 * The repository `owner` in an `owner:branch` head names.
 *
 * `owner/repo` says exactly which repository is meant. A bare `owner` can only mean
 * `owner/<base name>`: there is no fork network to search for another candidate (0049), so a
 * missing repository is refused rather than guessed.
 */
async function headRepository(
  deps: ApiDeps,
  claims: TokenClaims,
  access: Access,
  baseKey: string,
  owner: string,
): Promise<RepositoryProbe> {
  // `owner/repo` is explicit. Repository keys are `owner/name` here, so this form says
  // exactly which repository is meant; a bare `owner` cannot.
  if (owner.includes("/")) {
    return (await probeRepository(deps, claims, access, owner))
      ? { ok: true, key: owner }
      : { ok: false, status: 422, message: `The repository ${owner} does not exist.` };
  }

  const sameName = `${owner}/${nameOf(baseKey)}`;
  if (await probeRepository(deps, claims, access, sameName)) return { ok: true, key: sameName };

  return {
    ok: false,
    status: 422,
    message: `There is no repository ${sameName}. Name another repository as ${owner}/<repo>:<branch>.`,
  };
}

/**
 * Resolves the `head` of a pull request, which may name a branch in another repository.
 *
 * Accepted forms: `branch`, `owner:branch` and `owner/repo:branch`. Every branch is resolved
 * against the refs of the repository it names — never against the target's — because another
 * repository's branch is not a ref the target repository has.
 */
export async function resolvePullHead(
  deps: ApiDeps,
  claims: TokenClaims,
  access: Access,
  baseKey: string,
  raw: string,
): Promise<PullHeadOutcome> {
  const value = raw.trim();
  const separator = value.indexOf(":");
  const owner = separator === -1 ? "" : value.slice(0, separator).trim();
  const ref = separator === -1 ? value : value.slice(separator + 1).trim();
  if (!ref) return { ok: false, status: 422, message: `"${value}" does not name a branch.` };

  let repoKey = baseKey;
  if (owner) {
    const resolved = await headRepository(deps, claims, access, baseKey, owner);
    if (!resolved.ok) return resolved;
    repoKey = resolved.key;
  }

  const sha = await branchSha(deps, repoKey, ref);
  if (!sha) {
    return {
      ok: false,
      status: 422,
      message:
        repoKey === baseKey
          ? "The head or base branch does not exist."
          : `${repoKey} has no branch ${ref}.`,
    };
  }
  return { ok: true, head: { repoKey, ref, sha } };
}

/**
 * The head commit is only readable in the repository that stores it, so a route that diffs or
 * walks it refuses across the boundary instead of asking Enroute for an object it does not
 * have — which would answer a 500 about a missing object.
 */
function crossRepositoryRefusal(
  c: ApiContext,
  key: string,
  pull: PullRecord,
): Response | undefined {
  if (!pull.headRepo || pull.headRepo === key) return undefined;
  return apiError(
    c,
    422,
    `The head of this pull request is in ${pull.headRepo}; its diff and commits cannot be read through ${key}.`,
  );
}

async function protectionFor(
  repo: RepoStore,
  refname: string,
): Promise<ProtectionRecord | undefined> {
  // 0050: protection rules never match `pr/*`. A `refs/heads/*` rule is written for the
  // branches a maintainer pushes to, and swallowing proposal branches with it would block
  // the merge that deletes them (0056) and the direct push a maintainer may make (0055).
  if (isProposalRef(refname)) return undefined;
  return (await repo.protections.list()).find((rule) =>
    rule.pattern.endsWith("*")
      ? refname.startsWith(rule.pattern.slice(0, -1))
      : rule.pattern === refname,
  );
}

/**
 * Whether this caller may open the pull request for its own proposal branch (0049).
 *
 * A contributor has no write on the repository, so the ordinary "the branch is yours
 * because the repository is" test refuses the one route 0049 keeps for them. The branch
 * namespace is the permission: `pr/<login>/…` is the caller's, which is what
 * `post_receive` opened the draft from in the first place. The draft is created there
 * best effort, so this route is also the way back when that call never arrived.
 */
function mayOpenProposal(
  meta: { key: string; acceptOutsideContributions?: boolean },
  login: string,
  headRepo: string,
  ref: string,
): boolean {
  if (headRepo !== meta.key) return false;
  const owner = proposalOwner(proposalRef(ref));
  return owner !== undefined && owner === login && acceptsContributions(meta);
}

/**
 * Why the gate answered what it answered.
 *
 * `state` is REST's coarse vocabulary (`clean`, `blocked`, `dirty`, `unknown`); GraphQL needs
 * GitHub's finer one, and the two fields must not be derived twice. The reason is the same
 * evaluation, named — it changes no REST response, because every route reads only
 * `mergeable`, `state`, `message` and `requirements`.
 */
export type MergeabilityReason =
  | "clean"
  | "merged"
  | "closed"
  | "cross-repository"
  | "base-missing"
  | "behind"
  | "hold"
  | "approvals"
  | "checks-failing"
  | "checks-pending";

/** GitHub's `PullRequestReviewDecision`, in the same words. */
export type ReviewDecision = "APPROVED" | "CHANGES_REQUESTED" | "REVIEW_REQUIRED";

export interface MergeabilityStatus {
  mergeable: boolean;
  state: string;
  reason: MergeabilityReason;
  message: string;
  requirements: Array<ApprovalRequirement | RequirementState>;
  /** What reviews decided, independent of checks and of whether the gate is blocked. */
  reviewDecision: ReviewDecision | null;
}

/** The one merge gate (D41): REST, GraphQL and the merge queue all read this answer. */
export async function mergeability(
  deps: ApiDeps,
  key: string,
  repo: RepoStore,
  pull: PullRecord,
): Promise<MergeabilityStatus> {
  if (pull.state !== "open") {
    return {
      mergeable: false,
      state: pull.state === "merged" ? "unknown" : "dirty",
      reason: pull.state === "merged" ? "merged" : "closed",
      message: pull.state === "merged" ? "Already merged" : "Pull request is closed",
      requirements: [],
      reviewDecision: null,
    };
  }

  // The hold is a fact about the pull, not about the base branch, so it is read before
  // the answers that need the substrate: a pull that is "behind" still says somebody
  // asked for changes.
  const reviews = await repo.reviews.list();
  const holds = activeReviewHolds({ pull, reviews });
  const holdDecision: ReviewDecision | null = holds.length > 0 ? "CHANGES_REQUESTED" : null;

  // A head in another repository cannot be merged here: a squash merge reads the head's tree
  // and diff inside the target repository (D21), and this repository stores neither. The
  // answer names the repository instead of failing later on a missing object.
  if (pull.headRepo && pull.headRepo !== key) {
    return {
      mergeable: false,
      state: "blocked",
      reason: "cross-repository",
      message: `The head of this pull request is in ${pull.headRepo}; merging across repositories is not supported here. Merge it from a checkout.`,
      requirements: [],
      reviewDecision: holdDecision,
    };
  }

  const targetTip = await branchSha(deps, key, pull.baseRef);
  if (!targetTip) {
    return {
      mergeable: false,
      state: "dirty",
      reason: "base-missing",
      message: "The base branch no longer exists",
      requirements: [],
      reviewDecision: holdDecision,
    };
  }

  const upToDate = await deps.enroute.isAncestor(key, targetTip, pull.headSha);

  const rule = await protectionFor(repo, `refs/heads/${pull.baseRef}`);

  // The per-path rule set (0034) is the model when the deployment has one. The
  // legacy branch rule remains the answer for an installation that has not
  // turned approval rules on, so no repository loses its gate on upgrade.
  const approval = await evaluatePullApprovals(deps, key, pull);
  let requirements: Array<ApprovalRequirement | RequirementState>;
  let required: boolean;
  let approvalRefused: MergeRefused | undefined;
  if (approval) {
    requirements = approval.requirements;
    // A requirement that applies to this pull is what makes reviews mandatory for it; an
    // optional rule never does (0076).
    required = approval.requirements.some((requirement) => requirement.blocking);
    approvalRefused = approvalRefusal(approval);
  } else {
    const evaluation = await evaluateApprovals({
      rule,
      pull,
      reviews,
      team: (id) => deps.store.teams.get(id),
    });
    requirements = evaluation.requirements;
    required = (rule?.requiredApprovals ?? 0) > 0 || (rule?.approvalRules ?? []).length > 0;
    approvalRefused = evaluation.satisfied ? undefined : new MergeRefused(405, evaluation.message);
  }

  const approved = approvedReviewers({
    pull,
    reviews,
    dismissStale: rule?.dismissStale ?? true,
  });
  // Required reviews that are satisfied are APPROVED even when a check is about to
  // refuse the merge: the decision is about reviews, not about the merge.
  const reviewDecision: ReviewDecision | null = required
    ? approvalRefused
      ? "REVIEW_REQUIRED"
      : "APPROVED"
    : (holdDecision ?? (approved.size > 0 ? "APPROVED" : null));

  // A behind branch is the first thing to fix, so its sentence wins over policy — but the
  // review decision is still the reviews' answer, not the merge's.
  if (!upToDate) {
    return {
      mergeable: false,
      state: "blocked",
      reason: "behind",
      message: "The head branch is behind the base branch; update it and push again",
      requirements,
      reviewDecision: holdDecision ?? reviewDecision,
    };
  }

  // 0076: a hold blocks where a review requirement does. A branch that requires no review
  // still merges; the hold is shown by `reviewDecision` and the conversation, not enforced.
  if (required && holds.length > 0) {
    return {
      mergeable: false,
      state: "blocked",
      reason: "hold",
      message: holdMessage(holds),
      requirements,
      reviewDecision: "CHANGES_REQUESTED",
    };
  }

  if (approvalRefused) {
    return {
      mergeable: false,
      state: "blocked",
      reason: "approvals",
      message: approvalRefused.message,
      requirements,
      reviewDecision: "REVIEW_REQUIRED",
    };
  }

  // Required checks (D38) are as much a gate as a review, and a check with no result at
  // all blocks: silence is exactly what a required check is for.
  //
  // The branch's real tip is what gets gated, not `pull.headSha`: a push that the hook did
  // not see yet leaves the record stale, and gating the stale commit would let a new push
  // through on an old green build.
  const actualHead = (await branchSha(deps, key, pull.headRef)) ?? pull.headSha;
  const unsatisfied = await unsatisfiedChecks(repo, actualHead, rule?.requiredStatusChecks);
  if (unsatisfied.length > 0) {
    // GitHub separates a check that failed from one that has not answered: `UNSTABLE` versus
    // `BLOCKED`. The gate refuses both, so the distinction is read here once rather than
    // recomputed by whoever asks in GitHub's vocabulary.
    const results = await contextResults(repo, actualHead);
    const failing = unsatisfied.some((name) => results.get(name)?.state === "failure");
    return {
      mergeable: false,
      state: "blocked",
      reason: failing ? "checks-failing" : "checks-pending",
      message:
        unsatisfied.length === 1
          ? `Required check “${unsatisfied[0]}” has not passed on ${actualHead.slice(0, 7)}`
          : `Required checks have not passed: ${unsatisfied.join(", ")}`,
      requirements,
      reviewDecision,
    };
  }

  return {
    mergeable: true,
    state: "clean",
    reason: "clean",
    message: "Ready to merge",
    requirements,
    reviewDecision,
  };
}

/** The hold in the gate's vocabulary, naming every reviewer whose objection is standing. */
function holdMessage(holds: ReviewHold[]): string {
  const names = holds.map((hold) => `@${hold.login}`);
  const who =
    names.length === 1 ? names[0] : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
  return names.length === 1
    ? `Changes requested by ${who}; merging waits for their approval or a dismissal`
    : `Changes requested by ${who}; merging waits for their approvals or a dismissal`;
}

/**
 * Closes the issues the merged pull's own text asked for (0078).
 *
 * Runs after the merge is durable and never fails it: the commit exists and the pull is
 * merged, so a failure here leaves an issue open — visible, and fixable — where failing
 * the request would claim the merge did not happen. Each close is its own audited write,
 * with the merger as the actor.
 */
export async function closeLinkedIssues(
  deps: ApiDeps,
  key: string,
  pull: PullRecord,
  actor: Actor,
): Promise<number> {
  const repo = deps.store.repo(key);
  const targets = (await repo.closingLinks?.(pull.number)) ?? [];
  let closed = 0;
  for (const number of targets) {
    const issue = await repo.issues.get(String(number));
    // A number that names a pull is not in the issues collection, so "same-repository
    // issues only" is the lookup's own answer rather than a second check.
    if (!issue || issue.state !== "open") continue;
    const now = deps.now();
    const next: IssueRecord = {
      ...issue,
      state: "closed",
      closedAt: now,
      updatedAt: now,
      version: issue.version + 1,
    };
    try {
      await putWithAuditInput({ store: deps.store }, repo.issues, next, issue.version, {
        at: now,
        actor: { sub: actor.sub, login: actor.login },
        action: "issue.close",
        scope: key,
        target: `${key}#${number}`,
        detail: { by: "merge", pull: pull.number },
      });
      closed += 1;
      await notify(deps, {
        logins: [issue.author.login],
        actor: actor.login,
        repo: key,
        subjectType: "issue",
        subjectNumber: number,
        reason: "state_change",
        title: issue.title,
        url: htmlUrl(deps, `/${key}/issues/${number}`),
      }).catch(() => {
        // A notification is not the record; the close already landed.
      });
    } catch (error) {
      // One issue that will not close does not stop the others, and does not undo a merge.
      log.warn("could not close an issue the merge named", {
        repo: key,
        issue: number,
        pull: pull.number,
        ...(error instanceof Error ? { error: error.message } : {}),
      });
    }
  }
  return closed;
}

export interface MergeRequestOptions {
  /** The head the caller saw; a mismatch refuses rather than merge a new push. */
  expectedHeadSha?: string;
  commitTitle?: string;
  commitMessage?: string;
  /** Set by the merge queue, so the audit record says how the merge happened. */
  fromQueue?: boolean;
}

export type MergeOutcome =
  { ok: true; commitId: string; pull: PullRecord } | { ok: false; status: number; message: string };

/**
 * The one squash-merge implementation, shared by the REST endpoint and the
 * merge queue. Re-reading the pull here matters: a queue entry may have waited
 * while the author pushed again.
 */
export async function mergePullRequest(
  deps: ApiDeps,
  key: string,
  requested: PullRecord,
  actor: Actor,
  options: MergeRequestOptions = {},
): Promise<MergeOutcome> {
  const repo = deps.store.repo(key);
  const pull = await findPull(repo, requested.number);
  if (!pull) return { ok: false, status: 404, message: "Not Found" };
  if (pull.state !== "open") {
    return { ok: false, status: 405, message: "Pull request is not open" };
  }
  if (options.expectedHeadSha && options.expectedHeadSha !== pull.headSha) {
    return {
      ok: false,
      status: 409,
      message: "Head branch was modified. Review and try again.",
    };
  }

  const targetTip = await branchSha(deps, key, pull.baseRef);
  if (!targetTip) {
    return { ok: false, status: 422, message: "The base branch no longer exists." };
  }

  const status = await mergeability(deps, key, repo, pull);
  if (!status.mergeable) {
    return {
      ok: false,
      status: status.state === "blocked" ? 405 : 422,
      message: status.message,
    };
  }

  const committer = {
    name: actor.name ?? actor.login,
    email: actor.email ?? `${actor.login}@localhost`,
  };
  const author = {
    name: pull.author.name ?? pull.author.login,
    email: pull.author.email ?? `${pull.author.login}@localhost`,
  };

  try {
    const merged = await squashMerge(deps.enroute, {
      key,
      number: pull.number,
      title: options.commitTitle?.trim() || pull.title,
      body: options.commitMessage?.trim() || pull.body,
      headSha: pull.headSha,
      targetRef: `refs/heads/${pull.baseRef}`,
      targetTip,
      author,
      merger: committer,
    });

    // A merge is a push as far as a pipeline and a webhook subscriber are concerned, but
    // Enroute does not call `post_receive` for `CreateCommit`; every commit Korrekt makes
    // is announced the same way. Fire and forget: the merge already happened.
    announceCommit(deps, {
      repoKey: key,
      branch: pull.baseRef,
      before: targetTip,
      after: merged.commitId,
      actor,
      message: merged.message,
      timestamp: deps.now(),
    });

    const now = deps.now();
    // Every merge passes here — REST, GraphQL and the merge queue — so this is the one
    // place an audit record cannot be missed, cannot be written twice, and cannot land
    // without the merge it describes (0038).
    const updated = await mutatePullWithAudit(
      deps,
      repo,
      key,
      pull.number,
      (current) => ({
        ...current,
        state: "merged",
        mergedBy: actor,
        mergedAt: now,
        mergeCommit: merged.commitId,
        closedAt: now,
        updatedAt: now,
      }),
      (mergedPull) => ({
        id: `pull-merge-${key}-${mergedPull.number}-${mergedPull.version}`,
        version: 1,
        at: now,
        actor: { sub: actor.sub, login: actor.login },
        action: "pull.merge",
        scope: key,
        target: `${key}#${mergedPull.number}`,
        detail: {
          sha: merged.commitId,
          head_sha: pull.headSha,
          merge_queue: options.fromQueue === true,
        },
      }),
    );
    if (!updated) return { ok: false, status: 404, message: "Not Found" };

    deps.webhooks?.emit({
      repo: key,
      event: "pull_request",
      action: "closed",
      actor,
      data: { pull_request: pullPayload(updated) },
    });

    try {
      await closeLinkedIssues(deps, key, updated, actor);
    } catch (error) {
      // The merge is already a commit; a failed read here leaves the issues open.
      log.warn("could not read the issues the merge named", {
        repo: key,
        pull: pull.number,
        ...(error instanceof Error ? { error: error.message } : {}),
      });
    }

    // The source branch is not the merge itself; deleting it is an ordinary
    // ref update, and only when the rule for it allows deletion.
    const headRule = await protectionFor(repo, `refs/heads/${pull.headRef}`);
    if (pull.headRef !== pull.baseRef && !headRule?.blockDelete) {
      try {
        await deps.enroute.updateRefs(key, [
          { refname: `refs/heads/${pull.headRef}`, oldObjectId: pull.headSha },
        ]);
      } catch (error) {
        log.warn("could not delete merged head branch", { branch: pull.headRef, error });
      }
    }

    await notify(deps, {
      logins: [pull.author.login],
      actor: actor.login,
      repo: key,
      subjectType: "pull",
      subjectNumber: pull.number,
      reason: "merge",
      title: pull.title,
      url: htmlUrl(deps, `/${key}/pull/${pull.number}`),
    });

    return { ok: true, commitId: merged.commitId, pull: updated };
  } catch (error) {
    if (error instanceof MergeRefused) {
      return { ok: false, status: error.status, message: error.message };
    }
    if (error instanceof EnrouteError && (error.code === 9 || error.code === 10)) {
      return {
        ok: false,
        status: 409,
        message: "The base branch moved while merging; try again.",
      };
    }
    throw error;
  }
}

/** Everything the pull list narrows and orders by, parsed once. */
export interface PullListQuery {
  filter: RecordFilter;
  order: RecordOrder;
  /** False when SQL cannot answer this query exactly; the scan is then the answer. */
  expressible: boolean;
}

const PULL_LIST_PARAMS = new Set([
  "state",
  "head",
  "base",
  "sort",
  "direction",
  "page",
  "per_page",
]);

export function pullListQuery(query: Record<string, string>): PullListQuery {
  const state = query.state ?? "open";
  // GitHub's `closed` bucket also holds merged pulls, and the list route has always read
  // it that way — "not open", not "state equals closed".
  const filter: RecordFilter =
    state === "all" ? {} : state === "closed" ? { stateNot: "open" } : { state };

  const head = query.head;
  if (head) {
    const branch = head.includes(":") ? head.slice(head.indexOf(":") + 1) : head;
    filter.head = branch;
  }
  if (query.base) filter.base = query.base;

  const sort = query.sort ?? "created";
  const order: RecordOrder = {
    field: sort === "updated" ? "updatedAt" : "createdAt",
    direction: query.direction === "asc" ? "asc" : "desc",
  };

  return {
    filter,
    order,
    expressible: Object.keys(query).every((name) => PULL_LIST_PARAMS.has(name)),
  };
}

/**
 * The list the route answered before the store could narrow: filter in memory, then sort
 * with the original comparator. Also the reference the paged path must equal.
 */
export function selectPulls(items: readonly PullRecord[], query: PullListQuery): PullRecord[] {
  const { filter } = query;
  // Only the fields `pullListQuery` reads: a pull list has never honoured `labels`,
  // `creator` or `assignee`, and a filter it did not apply before must not start applying
  // one now.
  const selected = items.filter((pull) => {
    if (filter.state !== undefined && pull.state !== filter.state) return false;
    if (filter.stateNot !== undefined && pull.state === filter.stateNot) return false;
    if (filter.head !== undefined && pull.headRef !== filter.head) return false;
    if (filter.base !== undefined && pull.baseRef !== filter.base) return false;
    return true;
  });

  const direction = query.order.direction === "asc" ? 1 : -1;
  const key = query.order.field === "updatedAt" ? "updatedAt" : "createdAt";
  return [...selected].sort((left, right) => {
    const value = left[key] - right[key];
    return value === 0 ? 0 : value > 0 ? direction : -direction;
  });
}

/**
 * The repository stub inside a pull's head and base. GitHub asks two questions — the
 * boolean and the ladder — and a client that reads the wrong one should not disagree
 * with the repository it points at.
 */
async function repositoryStubVisibility(
  deps: ApiDeps,
  key: string,
): Promise<{ private: boolean; visibility: Visibility }> {
  const meta = await deps.store.repositories.get(key);
  const visibility: Visibility = meta ? visibilityOf(meta) : "organisation";
  return { private: visibility !== "public", visibility };
}

export function registerPullRoutes(api: Hono<ApiEnv>, deps: ApiDeps): void {
  api.get("/repos/:owner/:repo/pulls", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;

    const repo = deps.store.repo(loaded.key);
    const pulls = repo.pulls;
    const query = pullListQuery(c.req.query());
    const page = pagination(c);

    const render = async (items: PullRecord[]) => {
      // One cache for the page: labels and people repeat across rows, and every read is a
      // strong query the store answers one at a time (JsonCache).
      const cache = newJsonCache();
      return sendJson(
        c,
        await Promise.all(items.map((pull) => pullJson(deps, loaded.key, pull, repo, { cache }))),
      );
    };

    // Page and total from the store when SQL means exactly what the scan means; otherwise
    // the scan answers, as it always did (performance.md).
    if (query.expressible && filterInSql(query.filter) && pulls.listPage && pulls.count) {
      const [items, total] = await Promise.all([
        pulls.listPage({
          limit: page.perPage,
          offset: (page.page - 1) * page.perPage,
          filter: query.filter,
          order: query.order,
        }),
        pulls.count(query.filter),
      ]);
      setLink(c, total, page);
      return render(items);
    }

    const items = selectPulls(await pulls.list(), query);
    setLink(c, items.length, page);
    return render(paginate(items, page));
  });

  api.post("/repos/:owner/:repo/pulls", async (c) => {
    // Read on the target, then the write on the branch being proposed: for a head in the same
    // repository that is the same check as before, and for a head elsewhere it is a write on
    // that repository, never on the target (D3, D25). Opening a pull request is not a change
    // to the target — the merge is, and the merge route still demands write there.
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;

    const body = await readJson(c);
    if (!body) return unprocessable(c, "A JSON body is required.");

    const title = typeof body.title === "string" ? body.title.trim() : "";
    const headRaw = typeof body.head === "string" ? body.head : "";
    const baseRef = typeof body.base === "string" ? body.base : "";

    if (!title || !headRaw || !baseRef) {
      return unprocessable(c, "title, head and base are required.");
    }

    // An unqualified head is a branch of this repository, so the write check needs no ref read
    // and a caller who cannot write here is refused before anything is looked up — the same
    // answer, in the same order, as when this route required write to load the repository.
    // 0049 is the exception: a contributor's own `pr/<login>/…` branch is theirs to propose.
    const rawBranch = headRaw.includes(":") ? headRaw.slice(headRaw.indexOf(":") + 1) : headRaw;
    const rawHeadOwner = headRaw.includes(":")
      ? headRaw.slice(0, headRaw.indexOf(":"))
      : ownerOf(loaded.key);
    const rawIsProposal =
      rawHeadOwner === ownerOf(loaded.key) &&
      mayOpenProposal(loaded.meta, loaded.claims.login, loaded.key, rawBranch);
    if (!headRaw.includes(":") && !canWrite(await accessOf(c), loaded.key) && !rawIsProposal) {
      return forbidden(c, "You do not have write access to this repository.", "push");
    }

    const resolved = await resolvePullHead(
      deps,
      loaded.claims,
      await accessOf(c),
      loaded.key,
      headRaw,
    );
    if (!resolved.ok) return apiError(c, resolved.status, resolved.message);
    const head = resolved.head;
    const crossRepository = head.repoKey !== loaded.key;

    if (head.ref === baseRef && !crossRepository) {
      return unprocessable(c, "A pull request needs two different branches.");
    }
    if (
      !canWrite(await accessOf(c), head.repoKey) &&
      !mayOpenProposal(loaded.meta, loaded.claims.login, head.repoKey, head.ref)
    ) {
      return forbidden(
        c,
        crossRepository
          ? `You do not have write access to ${head.repoKey}, so its branches are not yours to propose.`
          : "You do not have write access to this repository.",
        "push",
      );
    }

    // 0054: a proposal branch and its pull request are 1:1. The draft normally exists
    // already; if one is open, this is the second pull request 0054 forbids rather than a
    // request to update it.
    const proposalHead = head.repoKey === loaded.key && isProposalRef(`refs/heads/${head.ref}`);
    if (proposalHead) {
      const existing = (await deps.store.repo(loaded.key).pulls.list()).find(
        (candidate) => candidate.state === "open" && candidate.headRef === head.ref,
      );
      if (existing) {
        return unprocessable(
          c,
          `A pull request already exists for this branch: ${htmlUrl(deps, `/${loaded.key}/pull/${existing.number}`)}.`,
        );
      }
    }

    const baseSha = await branchSha(deps, loaded.key, baseRef);
    if (!baseSha) {
      return unprocessable(c, "The head or base branch does not exist.");
    }
    if (!crossRepository && head.sha === baseSha) {
      return unprocessable(c, "The head branch has no commits the base branch lacks.");
    }

    // Merge bases are computed inside the target repository, so they can only be asked for
    // when the head is a branch of it. For a head elsewhere the question is not answerable
    // here at all — asking would look at a commit this repository does not store — and the
    // merge gate already refuses such a pull request for the same reason.
    if (!crossRepository) {
      const bases = await deps.enroute.findMergeBases(loaded.key, head.sha, baseSha);
      if (bases.exhausted) {
        return unprocessable(c, "The two branches share no history this repository can vouch for.");
      }
    }

    const repo = deps.store.repo(loaded.key);
    const number = await repo.allocate("pull");
    const actor = actorFromClaims(loaded.claims, deps.publicUrl);
    const now = deps.now();
    // Measured before it is written down, so the first list that contains this pull
    // already has its real size. A cross-repository head answers undefined here and the
    // record carries no `stats` at all: null in JSON, never a zero.
    const stats = await computePullStats(deps.enroute, loaded.key, {
      number,
      headSha: head.sha,
      baseSha,
      ...(crossRepository ? { headRepo: head.repoKey } : {}),
    });
    const pull: PullRecord = {
      id: String(number),
      version: 1,
      number,
      title,
      body: typeof body.body === "string" ? body.body : "",
      state: "open",
      // 0054: a proposal starts as a draft however it was opened — the first push usually
      // makes it, and a person who makes it by hand is working on the same branch.
      draft: body.draft === true || proposalHead,
      author: actor,
      headRef: head.ref,
      headSha: head.sha,
      // Absent for a branch of this repository.
      ...(crossRepository ? { headRepo: head.repoKey } : {}),
      baseRef,
      baseSha,
      createdAt: now,
      updatedAt: now,
      ...(proposalHead ? { lastPushAt: now } : {}),
      ...(stats ? { stats } : {}),
    };
    await repo.pulls.put(pull, 0);
    deps.webhooks?.emit({
      repo: loaded.key,
      event: "pull_request",
      action: "opened",
      actor,
      data: { pull_request: pullPayload(pull) },
    });

    await notify(deps, {
      logins: [loaded.meta.createdBy.login],
      actor: actor.login,
      repo: loaded.key,
      subjectType: "pull",
      subjectNumber: number,
      reason: "review_requested",
      title,
      url: htmlUrl(deps, `/${loaded.key}/pull/${number}`),
    });

    // A pipeline that declares `on: pull_request` is tested now, at the head this pull
    // request proposes, so the check a reviewer gates on exists before the first review
    // (D38). The trigger never throws — a pipeline that cannot be read leaves the pull
    // request standing — but it is awaited so the run exists by the time the server answers.
    // A later push to the branch is the `synchronize` half, and it arrives through
    // `post_receive` in `src/ci/trigger.ts`: a push is the only way a head branch moves.
    //
    // A head in another repository gets no run, and that is deliberate rather than an
    // omission. A run's pipeline is read from the commit it tests and its checks land in the
    // repository the run belongs to (D39); for a cross-repository head those are two
    // different repositories, and this pull request's gate reads this one. Running the other
    // repository's pipeline would execute build definitions whose result the gate never sees,
    // and running this repository's pipeline against a commit it does not store is not
    // possible at all. Neither is "the right code", so nothing runs: a cross-repository pull
    // request is reviewed on its diff, and CI for that head is its own repository's push run.
    if (crossRepository) {
      log.info("not starting a run: the head lives in another repository", {
        repo: loaded.key,
        head_repo: head.repoKey,
        pull: number,
      });
    } else {
      await createPullRequestTrigger(deps)({
        repoKey: loaded.key,
        number,
        headRef: head.ref,
        headSha: head.sha,
        baseRef,
        baseSha,
      });
    }

    return sendJson(c, await pullJson(deps, loaded.key, pull, repo, { fillStats: true }), 201);
  });

  api.get("/repos/:owner/:repo/pulls/:number", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;
    const number = pullNumber(c);
    if (!number) return c.json({ message: "Not Found" }, 404);

    const repo = deps.store.repo(loaded.key);
    const pull = await findPull(repo, number);
    if (!pull) return c.json({ message: "Not Found" }, 404);

    const format = pullSuffix(c);
    if (format) {
      const refused = crossRepositoryRefusal(c, loaded.key, pull);
      if (refused) return refused;
      const bases = await deps.enroute.findMergeBases(loaded.key, pull.headSha, pull.baseSha);
      const base = bases.baseCommitIds[0] ?? pull.baseSha;
      const diff = await deps.enroute.diffCommit(loaded.key, pull.headSha, base);
      const rendered = await renderChanges(deps, loaded.key, diff.changes);
      const body = diffText(rendered.files);
      return sendDiff(
        c,
        format === "patch"
          ? patchText(body, {
              sha: pull.headSha,
              author: {
                name: pull.author.name ?? pull.author.login,
                email: pull.author.email ?? `${pull.author.login}@localhost`,
              },
              date: pull.createdAt,
              subject: pull.title,
            })
          : body,
      );
    }

    const json = await pullJson(deps, loaded.key, pull, repo, { fillStats: true });
    const status = await mergeability(deps, loaded.key, repo, pull);
    return sendJson(c, {
      ...json,
      mergeable: status.mergeable,
      mergeable_state: status.state,
      // A list row does not pay for the reviews read, so this field is answered by the
      // single-pull and merge reads only.
      review_decision: status.reviewDecision,
    });
  });

  api.patch("/repos/:owner/:repo/pulls/:number", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;
    const number = pullNumber(c);
    if (!number) return c.json({ message: "Not Found" }, 404);
    const body = await readJson(c);
    if (!body) return unprocessable(c, "A JSON body is required.");

    const repo = deps.store.repo(loaded.key);
    const current = await findPull(repo, number);
    if (!current) return c.json({ message: "Not Found" }, 404);
    if (current.state === "merged" && body.state === "open") {
      return unprocessable(c, "A merged pull request cannot be reopened.");
    }
    // 0056: closing a proposal deletes its branch, so there is nothing left to reopen.
    // The conversation stays; a new push of the branch name opens a fresh draft.
    if (
      current.state === "closed" &&
      body.state === "open" &&
      isProposalRef(`refs/heads/${current.headRef}`)
    ) {
      return unprocessable(
        c,
        "A closed proposal cannot be reopened; push the branch again to open a new one.",
      );
    }

    const newBase = typeof body.base === "string" ? body.base : current.baseRef;
    const baseSha =
      newBase !== current.baseRef ? await branchSha(deps, loaded.key, newBase) : current.baseSha;
    if (!baseSha) return unprocessable(c, "The base branch does not exist.");

    const now = deps.now();
    // Normalised before the compare-and-set loop: `normaliseLabels` creates a label that
    // does not exist yet, and a retry would then collide with the record it just created.
    const labels =
      body.labels !== undefined
        ? await normaliseLabels(deps, repo, loaded.key, stringList(body.labels))
        : undefined;
    const assignees = body.assignees !== undefined ? stringList(body.assignees) : undefined;

    const updated = await mutatePull(repo, number, (pull) => {
      const next = { ...pull };
      if (typeof body.title === "string") next.title = body.title;
      if (typeof body.body === "string") next.body = body.body;
      if (typeof body.draft === "boolean") next.draft = body.draft;
      // `gh pr edit --add-label` / `--add-assignee` can land here instead of on the
      // `issues/:number` routes, so both fields are mutable on this route too.
      if (labels !== undefined) next.labels = labels;
      if (assignees !== undefined) next.assignees = assignees;
      if (typeof body.base === "string") {
        next.baseRef = newBase;
        next.baseSha = baseSha;
      }
      if (body.state === "open" || body.state === "closed") {
        next.state = body.state;
        if (body.state === "closed") next.closedAt = now;
        else delete next.closedAt;
      }
      next.updatedAt = now;
      return next;
    });
    if (!updated) return c.json({ message: "Not Found" }, 404);

    // 0056: the branch and the pull request are closed together. `deleteProposalBranch`
    // ignores every other branch, so closing an ordinary pull request changes nothing.
    if (updated.state === "closed" && current.state === "open") {
      await deleteProposalBranch(deps.enroute, loaded.key, updated);
    }

    deps.webhooks?.emit({
      repo: loaded.key,
      event: "pull_request",
      action:
        body.state === "closed" && current.state !== "closed"
          ? "closed"
          : body.state === "open" && current.state === "closed"
            ? "reopened"
            : "edited",
      actor: actorFromClaims(loaded.claims, deps.publicUrl),
      data: { pull_request: pullPayload(updated) },
    });
    return sendJson(c, await pullJson(deps, loaded.key, updated, repo, { fillStats: true }));
  });

  api.get("/repos/:owner/:repo/pulls/:number/files", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;
    const number = pullNumber(c);
    if (!number) return c.json({ message: "Not Found" }, 404);

    const repo = deps.store.repo(loaded.key);
    const pull = await findPull(repo, number);
    if (!pull) return c.json({ message: "Not Found" }, 404);

    const refused = crossRepositoryRefusal(c, loaded.key, pull);
    if (refused) return refused;

    const bases = await deps.enroute.findMergeBases(loaded.key, pull.headSha, pull.baseSha);
    const base = bases.baseCommitIds[0] ?? pull.baseSha;
    const diff = await deps.enroute.diffCommit(loaded.key, pull.headSha, base);
    const rendered = await renderChanges(deps, loaded.key, diff.changes);

    return sendJson(
      c,
      diff.changes.map((change, index) => {
        const stat = rendered.stats[index];
        const file = rendered.files[index];
        return {
          sha: change.newObjectId ?? change.oldObjectId ?? "",
          filename: change.path,
          status: change.oldObjectId ? (change.newObjectId ? "modified" : "removed") : "added",
          additions: stat?.additions ?? 0,
          deletions: stat?.deletions ?? 0,
          changes: (stat?.additions ?? 0) + (stat?.deletions ?? 0),
          ...(file ? { patch: unifiedDiff(file) } : {}),
          blob_url: apiUrl(
            deps,
            `/repos/${loaded.key}/git/blobs/${change.newObjectId ?? change.oldObjectId ?? ""}`,
          ),
          raw_url: htmlUrl(deps, `/${loaded.key}/raw/${pull.headRef}/${change.path}`),
          contents_url: apiUrl(
            deps,
            `/repos/${loaded.key}/contents/${change.path}?ref=${encodeURIComponent(pull.headRef)}`,
          ),
        };
      }),
    );
  });

  api.get("/repos/:owner/:repo/pulls/:number/commits", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;
    const number = pullNumber(c);
    if (!number) return c.json({ message: "Not Found" }, 404);

    const repo = deps.store.repo(loaded.key);
    const pull = await findPull(repo, number);
    if (!pull) return c.json({ message: "Not Found" }, 404);

    const refused = crossRepositoryRefusal(c, loaded.key, pull);
    if (refused) return refused;

    const bases = await deps.enroute.findMergeBases(loaded.key, pull.headSha, pull.baseSha);
    const base = bases.baseCommitIds[0] ?? pull.baseSha;
    // Typed, because an untyped array accepted a promise and served `[{}]`.
    const commits: Record<string, unknown>[] = [];
    let token = "";

    for (let page = 0; page < 3; page++) {
      const result = await deps.enroute.listCommits(loaded.key, pull.headSha, {
        limit: 100,
        pageToken: token,
      });
      for (const commit of result.commits) {
        if (commit.id === base) break;
        commits.push(await commitJson(deps, loaded.key, commit));
      }
      if (result.commits.some((commit) => commit.id === base)) break;
      token = result.nextPageToken;
      if (!token) break;
    }

    // Oldest first, as GitHub lists them: the walk is head-first for its stop condition,
    // and `gh` and editors print this array in order.
    return sendJson(c, commits.reverse());
  });

  api.get("/repos/:owner/:repo/pulls/:number/merge", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;
    const number = pullNumber(c);
    if (!number) return c.json({ message: "Not Found" }, 404);

    const repo = deps.store.repo(loaded.key);
    const pull = await findPull(repo, number);
    if (!pull) return c.json({ message: "Not Found" }, 404);
    const status = await mergeability(deps, loaded.key, repo, pull);

    return sendJson(c, {
      mergeable: status.mergeable,
      mergeable_state: status.state,
      merged: pull.state === "merged",
      message: status.message,
      requirements: status.requirements,
      review_decision: status.reviewDecision,
    });
  });

  api.put("/repos/:owner/:repo/pulls/:number/merge", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;
    const number = pullNumber(c);
    if (!number) return c.json({ message: "Not Found" }, 404);
    const body = (await readJson(c)) ?? {};

    const repo = deps.store.repo(loaded.key);
    const pull = await findPull(repo, number);
    if (!pull) return c.json({ message: "Not Found" }, 404);
    if (pull.state !== "open") {
      return c.json({ message: "Pull request is not open" }, 405);
    }

    const method = typeof body.merge_method === "string" ? body.merge_method : "squash";
    if (method !== "squash") {
      return unprocessable(
        c,
        "Korrekt supports squash merges only; true merge commits and rebase are not available.",
      );
    }
    if (typeof body.sha === "string" && body.sha !== pull.headSha) {
      return c.json({ message: "Head branch was modified. Review and try again." }, 409);
    }

    const actor = actorFromClaims(loaded.claims, deps.publicUrl);
    const outcome = await mergePullRequest(deps, loaded.key, pull, actor, {
      ...(typeof body.commit_title === "string" ? { commitTitle: body.commit_title } : {}),
      ...(typeof body.commit_message === "string" ? { commitMessage: body.commit_message } : {}),
    });
    if (!outcome.ok) {
      return c.json({ message: outcome.message }, outcome.status as never);
    }
    return sendJson(c, {
      sha: outcome.commitId,
      merged: true,
      message: "Pull Request successfully merged",
    });
  });

  // ── reviews ─────────────────────────────────────────────────────────────
  const reviewJson = async (
    deps: ApiDeps,
    key: string,
    pullNumberValue: number,
    review: ReviewRecord,
  ) => ({
    id: numericId(review.id),
    node_id: nodeId("PullRequestReview", review.id),
    user: await userJson(deps, review.author.login),
    body: review.body,
    state:
      review.dismissedAt !== undefined
        ? "DISMISSED"
        : review.state === "approved"
          ? "APPROVED"
          : review.state === "changes_requested"
            ? "CHANGES_REQUESTED"
            : "COMMENTED",
    html_url: htmlUrl(
      deps,
      `/${key}/pull/${pullNumberValue}#pullrequestreview-${numericId(review.id)}`,
    ),
    pull_request_url: apiUrl(deps, `/repos/${key}/pulls/${pullNumberValue}`),
    submitted_at: iso(review.submittedAt),
    commit_id: review.commitId,
    author_association: "MEMBER",
  });

  api.get("/repos/:owner/:repo/pulls/:number/reviews", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;
    const number = pullNumber(c);
    if (!number) return c.json({ message: "Not Found" }, 404);
    const repo = deps.store.repo(loaded.key);
    const items = (await repo.reviews.list())
      .filter((review) => review.pullNumber === number)
      .sort((left, right) => left.submittedAt - right.submittedAt);
    return sendJson(
      c,
      await Promise.all(items.map((review) => reviewJson(deps, loaded.key, number, review))),
    );
  });

  const requestedReviewers = (add: boolean) => async (c: ApiContext) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;
    const number = pullNumber(c);
    if (!number) return c.json({ message: "Not Found" }, 404);
    const repo = deps.store.repo(loaded.key);
    const pull = await findPull(repo, number);
    if (!pull) return c.json({ message: "Not Found" }, 404);

    const body = await readJson(c);
    const reviewers = Array.isArray(body?.reviewers)
      ? body.reviewers.filter((login): login is string => typeof login === "string")
      : [];
    const teams = Array.isArray(body?.team_reviewers)
      ? body.team_reviewers.filter((id): id is string => typeof id === "string")
      : [];
    for (const team of teams) {
      if (!(await deps.store.teams.has(team))) {
        return unprocessable(c, `No team ${team} exists in this installation.`);
      }
    }

    const people = new Set(pull.requestedReviewers ?? []);
    const teamIds = new Set(pull.requestedTeams ?? []);
    for (const login of reviewers) {
      if (add) people.add(login);
      else people.delete(login);
    }
    for (const team of teams) {
      if (add) teamIds.add(team);
      else teamIds.delete(team);
    }

    const updated: PullRecord = {
      ...pull,
      requestedReviewers: [...people],
      requestedTeams: [...teamIds],
      version: pull.version + 1,
      updatedAt: deps.now(),
    };
    await repo.pulls.put(updated, pull.version);
    return sendJson(c, await pullJson(deps, loaded.key, updated, repo, { fillStats: true }));
  };

  api.post("/repos/:owner/:repo/pulls/:number/requested_reviewers", requestedReviewers(true));
  api.delete("/repos/:owner/:repo/pulls/:number/requested_reviewers", requestedReviewers(false));

  api.post("/repos/:owner/:repo/pulls/:number/reviews", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;
    const number = pullNumber(c);
    if (!number) return c.json({ message: "Not Found" }, 404);
    const body = await readJson(c);
    if (!body || typeof body.event !== "string") {
      return unprocessable(c, "event is required.");
    }

    const repo = deps.store.repo(loaded.key);
    const pull = await findPull(repo, number);
    if (!pull) return c.json({ message: "Not Found" }, 404);

    const state =
      body.event === "APPROVE"
        ? "approved"
        : body.event === "REQUEST_CHANGES"
          ? "changes_requested"
          : "commented";
    const actor = actorFromClaims(loaded.claims, deps.publicUrl);
    const now = deps.now();

    const approvalStore = approvalStoreFor(deps);
    const requested =
      typeof body.capacity === "string"
        ? body.capacity
        : typeof body.approving_as === "string"
          ? body.approving_as
          : undefined;
    let capacity: string | undefined;
    let ruleId: string | undefined;
    if (state === "approved") {
      const chosen = await reviewCapacity(deps, loaded.key, pull, actor.login, requested);
      if (!chosen.ok) return unprocessable(c, chosen.message);
      capacity = chosen.capacity;
      ruleId = chosen.ruleId;
    } else if (approvalStore) {
      // A later review withdraws the earlier capacity: one per person per pull.
      await approvalStore.deleteSatisfaction(loaded.key, number, actor.login);
    }

    const review: ReviewRecord = {
      id: crypto.randomUUID(),
      version: 1,
      pullNumber: number,
      author: actor,
      state,
      body: typeof body.body === "string" ? body.body : "",
      commitId: pull.headSha,
      submittedAt: now,
      ...(capacity ? { capacity } : {}),
    };
    await repo.reviews.put(review, 0);

    if (state === "approved" && approvalStore && capacity) {
      await approvalStore.putSatisfaction({
        scope: loaded.key,
        pullNumber: number,
        ...(ruleId ? { ruleId } : {}),
        approver: actor.login,
        capacity,
        headSha: pull.headSha,
        satisfiedAt: now,
      });
    }

    // A review answers the request: the reviewer leaves the waiting list, and so does a
    // team the reviewer belongs to.
    const waiting = (pull.requestedReviewers ?? []).filter((login) => login !== actor.login);
    const waitingTeams: string[] = [];
    for (const id of pull.requestedTeams ?? []) {
      const team = await deps.store.teams.get(id);
      if (!team?.members.includes(actor.login)) waitingTeams.push(id);
    }
    if (
      waiting.length !== (pull.requestedReviewers ?? []).length ||
      waitingTeams.length !== (pull.requestedTeams ?? []).length
    ) {
      await repo.pulls.put(
        {
          ...pull,
          requestedReviewers: waiting,
          requestedTeams: waitingTeams,
          version: pull.version + 1,
          updatedAt: now,
        },
        pull.version,
      );
    }

    if (Array.isArray(body.comments)) {
      for (const comment of body.comments) {
        if (typeof comment !== "object" || comment === null) continue;
        const record = comment as Record<string, unknown>;
        if (typeof record.body !== "string" || typeof record.path !== "string") continue;
        const reviewComment: ReviewCommentRecord = {
          id: crypto.randomUUID(),
          version: 1,
          pullNumber: number,
          reviewId: review.id,
          author: actor,
          path: record.path,
          ...(typeof record.line === "number" ? { line: record.line } : {}),
          ...(record.side === "LEFT" || record.side === "RIGHT" ? { side: record.side } : {}),
          body: record.body,
          createdAt: now,
        };
        await repo.reviewComments.put(reviewComment, 0);
      }
    }

    await notify(deps, {
      logins: [pull.author.login],
      actor: actor.login,
      repo: loaded.key,
      subjectType: "pull",
      subjectNumber: number,
      reason: "review_requested",
      title: pull.title,
      url: htmlUrl(deps, `/${loaded.key}/pull/${number}`),
    });

    deps.webhooks?.emit({
      repo: loaded.key,
      event: "pull_request_review",
      action: "submitted",
      actor,
      data: {
        pull_request: pullPayload(pull),
        review: reviewPayload(review),
      },
    });
    await auditRequest(c, deps, {
      action: "review.submit",
      claims: loaded.claims,
      scope: loaded.key,
      target: `${loaded.key}#${number}`,
      detail: { review: state, commit_id: pull.headSha },
    });
    return sendJson(c, await reviewJson(deps, loaded.key, number, review), 201);
  });

  /**
   * Dismiss a review's verdict (0076).
   *
   * GitHub's route and body: a message is required, because the reviewer is told why
   * their hold was lifted. The review is kept with its verdict and the dismissal; a
   * dismissed verdict no longer counts toward a requirement and no longer holds a merge.
   */
  api.put("/repos/:owner/:repo/pulls/:number/reviews/:reviewId/dismissals", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;
    const number = pullNumber(c);
    const reviewId = Number.parseInt(c.req.param("reviewId") ?? "", 10);
    if (!number || !Number.isInteger(reviewId)) return c.json({ message: "Not Found" }, 404);

    const body = (await readJson(c)) ?? {};
    const message = typeof body.message === "string" ? body.message.trim() : "";
    if (!message) {
      return unprocessable(c, "A dismissal needs a message, so the reviewer learns why.");
    }

    const repo = deps.store.repo(loaded.key);
    const pull = await findPull(repo, number);
    if (!pull) return c.json({ message: "Not Found" }, 404);
    const review = (await repo.reviews.list()).find(
      (candidate) => candidate.pullNumber === number && numericId(candidate.id) === reviewId,
    );
    if (!review) return c.json({ message: "Not Found" }, 404);
    if (review.dismissedAt !== undefined) {
      return unprocessable(c, "That review has already been dismissed.");
    }
    if (review.state === "commented") {
      return unprocessable(c, "A comment has no verdict to dismiss.");
    }

    // Where approvals are satisfactions (0030) rather than reviews, a dismissed approval
    // must stop counting. It is withdrawn before the review is marked, because that order
    // fails closed: if this succeeds and the record write does not, the pull is merely
    // blocked again, and the reviewer can approve once more.
    if (review.state === "approved") {
      const approvals = approvalStoreFor(deps);
      if (approvals) {
        try {
          await approvals.deleteSatisfaction(loaded.key, number, review.author.login);
        } catch {
          return c.json(
            { message: "The approval could not be withdrawn; the review was not dismissed." },
            500,
          );
        }
      }
    }

    const actor = actorFromClaims(loaded.claims, deps.publicUrl);
    const dismissed: ReviewRecord = {
      ...review,
      version: review.version + 1,
      dismissedAt: deps.now(),
      dismissedBy: actor,
      dismissalMessage: message,
    };
    try {
      await putWithAudit(c, deps, repo.reviews, dismissed, review.version, {
        action: "review.dismiss",
        claims: loaded.claims,
        scope: loaded.key,
        target: `${loaded.key}#${number}`,
        detail: {
          review: review.state,
          review_id: numericId(review.id),
          reviewer: review.author.login,
        },
      });
    } catch (error) {
      if (error instanceof ConflictError) {
        return c.json({ message: "The review was changed; try again." }, 409);
      }
      throw error;
    }

    deps.webhooks?.emit({
      repo: loaded.key,
      event: "pull_request_review",
      action: "dismissed",
      actor,
      data: {
        pull_request: pullPayload(pull),
        review: reviewPayload(dismissed),
      },
    });
    return sendJson(c, await reviewJson(deps, loaded.key, number, dismissed));
  });

  const reviewCommentJson = async (deps: ApiDeps, key: string, comment: ReviewCommentRecord) => ({
    id: numericId(comment.id),
    node_id: nodeId("PullRequestReviewComment", comment.id),
    url: apiUrl(deps, `/repos/${key}/pulls/comments/${numericId(comment.id)}`),
    html_url: htmlUrl(
      deps,
      `/${key}/pull/${comment.pullNumber}#discussion_r${numericId(comment.id)}`,
    ),
    pull_request_url: apiUrl(deps, `/repos/${key}/pulls/${comment.pullNumber}`),
    user: await userJson(deps, comment.author.login),
    body: comment.body,
    path: comment.path,
    ...(comment.line !== undefined ? { line: comment.line } : {}),
    ...(comment.side ? { side: comment.side } : {}),
    created_at: iso(comment.createdAt),
    updated_at: iso(comment.createdAt),
    author_association: "MEMBER",
  });

  api.get("/repos/:owner/:repo/pulls/:number/comments", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;
    const number = pullNumber(c);
    if (!number) return c.json({ message: "Not Found" }, 404);
    const items = (await deps.store.repo(loaded.key).reviewComments.list())
      .filter((comment) => comment.pullNumber === number)
      .sort((left, right) => left.createdAt - right.createdAt);
    return sendJson(
      c,
      await Promise.all(items.map((comment) => reviewCommentJson(deps, loaded.key, comment))),
    );
  });

  api.post("/repos/:owner/:repo/pulls/:number/comments", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;
    const number = pullNumber(c);
    if (!number) return c.json({ message: "Not Found" }, 404);
    const body = await readJson(c);
    if (!body || typeof body.body !== "string" || typeof body.path !== "string") {
      return unprocessable(c, "body and path are required.");
    }

    const repo = deps.store.repo(loaded.key);
    const pull = await findPull(repo, number);
    if (!pull) return c.json({ message: "Not Found" }, 404);

    const actor = actorFromClaims(loaded.claims, deps.publicUrl);
    const comment: ReviewCommentRecord = {
      id: crypto.randomUUID(),
      version: 1,
      pullNumber: number,
      author: actor,
      path: body.path,
      ...(typeof body.line === "number" ? { line: body.line } : {}),
      ...(body.side === "LEFT" || body.side === "RIGHT" ? { side: body.side } : {}),
      body: body.body,
      createdAt: deps.now(),
    };
    await repo.reviewComments.put(comment, 0);
    return sendJson(c, await reviewCommentJson(deps, loaded.key, comment), 201);
  });

  api.delete("/repos/:owner/:repo/pulls/comments/:comment", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;
    const id = Number(c.req.param("comment"));
    const repo = deps.store.repo(loaded.key);
    const comment = (await repo.reviewComments.list()).find(
      (candidate) => numericId(candidate.id) === id,
    );
    if (!comment) return c.json({ message: "Not Found" }, 404);
    await repo.reviewComments.delete(comment.id, comment.version);
    return c.body(null, 204);
  });
}
