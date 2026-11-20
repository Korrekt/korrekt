import type { Hono } from "hono";

import { EnrouteError } from "../../enroute/grpc/status";
import { keysOwnedBy } from "../../enroute/api/registry";
import { notify } from "../../policy/notifications";
import { pullPayload, reviewPayload } from "../../webhooks/payloads";
import { diffText, patchText, renderChanges, sendDiff } from "./diffs";
import { unifiedDiff } from "../../lib/diff";
import { MergeRefused, squashMerge } from "../../policy/merge";
import { createPushTrigger, createPullRequestTrigger } from "../../ci/trigger";
import { evaluateApprovals, type ApprovalRequirement } from "../../policy/approvals";
import type { Access } from "../../policy/access";
import type { TokenClaims } from "../../enroute/hooks/token";
import { unsatisfiedChecks } from "../../policy/checks";
import { ConflictError } from "../../store/jsonl";
import type {
  Actor,
  ProtectionRecord,
  PullRecord,
  RepoStore,
  ReviewCommentRecord,
  ReviewRecord,
} from "../../store/types";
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
  forbidden,
  htmlUrl,
  iso,
  loadRepo,
  metaFor,
  nameOf,
  nodeId,
  numericId,
  ownerOf,
  paginate,
  pagination,
  repositoryJson,
  sendJson,
  setLink,
  unprocessable,
  userJson,
  type ApiDeps,
  type ApiEnv,
  type ApiContext,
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

function pullJson(
  deps: ApiDeps,
  key: string,
  pull: PullRecord,
  repo: RepoStore,
): Record<string, unknown> {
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
  const labels = (pull.labels ?? []).map((labelName) =>
    labelJson(
      deps,
      key,
      repo.labels.get(labelName) ?? {
        id: labelName,
        name: labelName,
        color: "ededed",
        description: "",
        version: 1,
      },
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
    user: userJson(deps, pull.author.login),
    body: pull.body,
    created_at: iso(pull.createdAt),
    updated_at: iso(pull.updatedAt),
    closed_at: pull.closedAt ? iso(pull.closedAt) : null,
    merged_at: pull.mergedAt ? iso(pull.mergedAt) : null,
    merge_commit_sha: pull.mergeCommit ?? null,
    assignee: pull.assignees?.[0]
      ? userJson(deps, pull.assignees[0])
      : null,
    assignees: (pull.assignees ?? []).map((login) => userJson(deps, login)),
    requested_reviewers: (pull.requestedReviewers ?? []).map((login) => userJson(deps, login)),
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
      user: userJson(deps, headOwner),
      repo: {
        id: numericId(`repo:${headKey}`),
        node_id: nodeId("Repository", headKey),
        name: headName,
        full_name: headKey,
        private: deps.store.repositories.get(headKey)?.private ?? false,
        owner: userJson(deps, headOwner),
        url: apiUrl(deps, `/repos/${headKey}`),
        html_url: htmlUrl(deps, `/${headKey}`),
      },
    },
    base: {
      label: `${owner}:${pull.baseRef}`,
      ref: pull.baseRef,
      sha: pull.baseSha,
      user: userJson(deps, owner),
      repo: {
        id: numericId(`repo:${key}`),
        node_id: nodeId("Repository", key),
        name,
        full_name: key,
        private: deps.store.repositories.get(key)?.private ?? false,
        owner: userJson(deps, owner),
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
    merged: pull.state === "merged",
    mergeable: pull.state === "open",
    mergeable_state: pull.state === "open" ? "clean" : "unknown",
    merged_by: pull.mergedBy ? userJson(deps, pull.mergedBy.login) : null,
    comments: 0,
    review_comments: 0,
    maintainer_can_modify: false,
    commits: 0,
    additions: 0,
    deletions: 0,
    changed_files: 0,
  };
}

function findPull(repo: RepoStore, number: number): PullRecord | undefined {
  return repo.pulls.get(String(number));
}

function mutatePull(
  repo: RepoStore,
  number: number,
  change: (pull: PullRecord) => PullRecord,
): PullRecord | undefined {
  for (let attempt = 0; attempt < 5; attempt++) {
    const current = findPull(repo, number);
    if (!current) return undefined;
    const next = { ...change(current), version: current.version + 1 };
    try {
      return repo.pulls.put(next, current.version);
    } catch (error) {
      if (error instanceof ConflictError) continue;
      throw error;
    }
  }
  throw new ConflictError(`pull ${number} kept changing`);
}

async function branchSha(
  deps: ApiDeps,
  key: string,
  branch: string,
): Promise<string | undefined> {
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
  | { ok: true; head: PullHead }
  | { ok: false; status: number; message: string };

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
  return canRead(access, key, metaFor(deps, key, repo, claims));
}

/**
 * The repository `owner` in an `owner:branch` head names.
 *
 * A fork keeps its parent's name, so `owner/<parent name>` is tried first. Failing that, the
 * forks of the parent under that owner are the candidates — one of them is the answer, and
 * more than one is refused rather than guessed, because a guess resolves the head in the
 * wrong repository and every reader then answers about the wrong commit.
 */
async function headRepository(
  deps: ApiDeps,
  claims: TokenClaims,
  access: Access,
  baseKey: string,
  owner: string,
): Promise<RepositoryProbe> {
  // `owner/repo` is explicit. Repository keys are `owner/name` here, so this form says
  // exactly which repository is meant; GitHub's `owner:branch` assumes the fork kept the
  // parent's name and cannot say.
  if (owner.includes("/")) {
    return (await probeRepository(deps, claims, access, owner))
      ? { ok: true, key: owner }
      : { ok: false, status: 422, message: `The repository ${owner} does not exist.` };
  }

  const sameName = `${owner}/${nameOf(baseKey)}`;
  if (await probeRepository(deps, claims, access, sameName)) return { ok: true, key: sameName };

  const forks: string[] = [];
  for (const key of keysOwnedBy(deps.registry, owner)) {
    if (key === baseKey || deps.store.repositories.get(key)?.forkOf !== baseKey) continue;
    if (!(await probeRepository(deps, claims, access, key))) continue;
    forks.push(key);
  }

  if (forks.length === 1) return { ok: true, key: forks[0] as string };
  if (forks.length === 0) {
    return {
      ok: false,
      status: 422,
      message: `There is no repository ${sameName} and no fork of ${baseKey} under ${owner}.`,
    };
  }
  return {
    ok: false,
    status: 422,
    message: `${owner} has more than one fork of ${baseKey}; name one as ${owner}/<repo>:<branch>.`,
  };
}

/**
 * Resolves the `head` of a pull request, which may name a branch in another repository.
 *
 * Accepted forms: `branch`, `owner:branch` and `owner/repo:branch`. Every branch is resolved
 * against the refs of the repository it names — never against the target's — because a fork's
 * branch is not a ref the target repository has.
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

function protectionFor(
  repo: RepoStore,
  refname: string,
): ProtectionRecord | undefined {
  return repo.protections
    .list()
    .find((rule) =>
      rule.pattern.endsWith("*")
        ? refname.startsWith(rule.pattern.slice(0, -1))
        : rule.pattern === refname,
    );
}

async function mergeability(
  deps: ApiDeps,
  key: string,
  repo: RepoStore,
  pull: PullRecord,
): Promise<{
  mergeable: boolean;
  state: string;
  message: string;
  requirements: ApprovalRequirement[];
}> {
  if (pull.state !== "open") {
    return {
      mergeable: false,
      state: pull.state === "merged" ? "unknown" : "dirty",
      message: pull.state === "merged" ? "Already merged" : "Pull request is closed",
      requirements: [],
    };
  }

  // A head in another repository cannot be merged here: a squash merge reads the head's tree
  // and diff inside the target repository (D21), and this repository stores neither. The
  // answer names the repository instead of failing later on a missing object.
  if (pull.headRepo && pull.headRepo !== key) {
    return {
      mergeable: false,
      state: "blocked",
      message: `The head of this pull request is in ${pull.headRepo}; merging across repositories is not supported here. Merge it from a checkout.`,
      requirements: [],
    };
  }

  const targetTip = await branchSha(deps, key, pull.baseRef);
  if (!targetTip) {
    return {
      mergeable: false,
      state: "dirty",
      message: "The base branch no longer exists",
      requirements: [],
    };
  }

  const upToDate = await deps.enroute.isAncestor(key, targetTip, pull.headSha);
  if (!upToDate) {
    return {
      mergeable: false,
      state: "blocked",
      message: "The head branch is behind the base branch; update it and push again",
      requirements: [],
    };
  }

  const rule = protectionFor(repo, `refs/heads/${pull.baseRef}`);
  const evaluation = evaluateApprovals({
    rule,
    pull,
    reviews: repo.reviews.list(),
    team: (id) => deps.store.teams.get(id),
  });
  if (!evaluation.satisfied) {
    return {
      mergeable: false,
      state: "blocked",
      message: evaluation.message,
      requirements: evaluation.requirements,
    };
  }

  // Required checks (D38) are as much a gate as a review, and a check with no result at
  // all blocks: silence is exactly what a required check is for.
  //
  // The branch's real tip is what gets gated, not `pull.headSha`: a push that the hook did
  // not see yet leaves the record stale, and gating the stale commit would let a new push
  // through on an old green build.
  const actualHead = (await branchSha(deps, key, pull.headRef)) ?? pull.headSha;
  const unsatisfied = unsatisfiedChecks(repo, actualHead, rule?.requiredStatusChecks);
  if (unsatisfied.length > 0) {
    return {
      mergeable: false,
      state: "blocked",
      message:
        unsatisfied.length === 1
          ? `Required check “${unsatisfied[0]}” has not passed on ${actualHead.slice(0, 7)}`
          : `Required checks have not passed: ${unsatisfied.join(", ")}`,
      requirements: evaluation.requirements,
    };
  }

  return {
    mergeable: true,
    state: "clean",
    message: "Ready to merge",
    requirements: evaluation.requirements,
  };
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
  | { ok: true; commitId: string; pull: PullRecord }
  | { ok: false; status: number; message: string };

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
  const pull = findPull(repo, requested.number);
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

    // A merge is a push as far as a pipeline is concerned, but Enroute does not call
    // `post_receive` for `CreateCommit`, so the trigger runs here. Fire and forget: a
    // pipeline that cannot be read must never fail a merge that already happened.
    void createPushTrigger(deps)({
      repoKey: key,
      ref: `refs/heads/${pull.baseRef}`,
      after: merged.commitId,
    });

    const now = deps.now();
    const updated = mutatePull(repo, pull.number, (current) => ({
      ...current,
      state: "merged",
      mergedBy: actor,
      mergedAt: now,
      mergeCommit: merged.commitId,
      closedAt: now,
      updatedAt: now,
    }));
    if (!updated) return { ok: false, status: 404, message: "Not Found" };

    deps.webhooks?.emit({
      repo: key,
      event: "pull_request",
      action: "closed",
      actor,
      data: { pull_request: pullPayload(updated) },
    });

    // The source branch is not the merge itself; deleting it is an ordinary
    // ref update, and only when the rule for it allows deletion.
    const headRule = protectionFor(repo, `refs/heads/${pull.headRef}`);
    if (pull.headRef !== pull.baseRef && !headRule?.blockDelete) {
      try {
        await deps.enroute.updateRefs(key, [
          { refname: `refs/heads/${pull.headRef}`, oldObjectId: pull.headSha },
        ]);
      } catch (error) {
        log.warn("could not delete merged head branch", { branch: pull.headRef, error });
      }
    }

    notify(deps, {
      logins: [pull.author.login],
      actor: actor.login,
      repo: key,
      subjectType: "pull",
      subjectNumber: pull.number,
      reason: "merge",
      title: pull.title,
      url: htmlUrl(deps, `/${key}/pull/${pull.number}`),
    });

    // Every merge passes here — REST, GraphQL and the merge queue — so this is the one
    // place an audit record cannot be missed, and cannot be written twice.
    recordAudit(deps.store, {
      at: now,
      actor: { sub: actor.sub, login: actor.login },
      action: "pull.merge",
      scope: key,
      target: `${key}#${pull.number}`,
      detail: {
        sha: merged.commitId,
        head_sha: pull.headSha,
        merge_queue: options.fromQueue === true,
      },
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

export function registerPullRoutes(api: Hono<ApiEnv>, deps: ApiDeps): void {
  api.get("/repos/:owner/:repo/pulls", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;

    const repo = deps.store.repo(loaded.key);
    let items = repo.pulls.list();
    const state = c.req.query("state") ?? "open";
    if (state !== "all") {
      items = items.filter((pull) =>
        state === "closed" ? pull.state !== "open" : pull.state === "open",
      );
    }

    const head = c.req.query("head");
    if (head) {
      const branch = head.includes(":") ? head.slice(head.indexOf(":") + 1) : head;
      items = items.filter((pull) => pull.headRef === branch);
    }
    const base = c.req.query("base");
    if (base) items = items.filter((pull) => pull.baseRef === base);

    const sort = c.req.query("sort") ?? "created";
    const direction = c.req.query("direction") === "asc" ? 1 : -1;
    items.sort((left, right) => {
      const value =
        sort === "updated"
          ? left.updatedAt - right.updatedAt
          : left.createdAt - right.createdAt;
      return value === 0 ? 0 : value > 0 ? direction : -direction;
    });

    const page = pagination(c);
    setLink(c, items.length, page);
    return sendJson(
      c,
      paginate(items, page).map((pull) => pullJson(deps, loaded.key, pull, repo)),
    );
  });

  api.post("/repos/:owner/:repo/pulls", async (c) => {
    // Read on the target, then the write on the branch being proposed: for a head in the same
    // repository that is the same check as before, and for a fork it is a write on the fork,
    // never on the target (D3, D25). Opening a pull request is not a change to the target —
    // the merge is, and the merge route still demands write there.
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
    if (!headRaw.includes(":") && !canWrite(accessOf(c), loaded.key)) {
      return forbidden(c, "You do not have write access to this repository.", "push");
    }

    const resolved = await resolvePullHead(deps, loaded.claims, accessOf(c), loaded.key, headRaw);
    if (!resolved.ok) return apiError(c, resolved.status, resolved.message);
    const head = resolved.head;
    const crossRepository = head.repoKey !== loaded.key;

    if (head.ref === baseRef && !crossRepository) {
      return unprocessable(c, "A pull request needs two different branches.");
    }
    if (!canWrite(accessOf(c), head.repoKey)) {
      return forbidden(
        c,
        crossRepository
          ? `You do not have write access to ${head.repoKey}, so its branches are not yours to propose.`
          : "You do not have write access to this repository.",
        "push",
      );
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
    const number = repo.allocate("pull");
    const actor = actorFromClaims(loaded.claims, deps.publicUrl);
    const now = deps.now();
    const pull: PullRecord = {
      id: String(number),
      version: 1,
      number,
      title,
      body: typeof body.body === "string" ? body.body : "",
      state: "open",
      draft: body.draft === true,
      author: actor,
      headRef: head.ref,
      headSha: head.sha,
      // Absent for a branch here, which is what every record written before forks means.
      ...(crossRepository ? { headRepo: head.repoKey } : {}),
      baseRef,
      baseSha,
      createdAt: now,
      updatedAt: now,
    };
    repo.pulls.put(pull, 0);
    deps.webhooks?.emit({
      repo: loaded.key,
      event: "pull_request",
      action: "opened",
      actor,
      data: { pull_request: pullPayload(pull) },
    });

    notify(deps, {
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
    // different repositories, and this pull request's gate reads this one. Running the
    // fork's pipeline would execute fork-authored build definitions whose result the gate
    // never sees, and running this repository's pipeline against a commit it does not store
    // is not possible at all. Neither is "the right code", so nothing runs: a cross-repository
    // pull request is reviewed on its diff, and CI for a fork is the fork's own push run.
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

    return sendJson(c, pullJson(deps, loaded.key, pull, repo), 201);
  });

  api.get("/repos/:owner/:repo/pulls/:number", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;
    const number = pullNumber(c);
    if (!number) return c.json({ message: "Not Found" }, 404);

    const repo = deps.store.repo(loaded.key);
    const pull = findPull(repo, number);
    if (!pull) return c.json({ message: "Not Found" }, 404);

    const format = pullSuffix(c);
    if (format) {
      const refused = crossRepositoryRefusal(c, loaded.key, pull);
      if (refused) return refused;
      const bases = await deps.enroute.findMergeBases(
        loaded.key,
        pull.headSha,
        pull.baseSha,
      );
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

    const json = pullJson(deps, loaded.key, pull, repo);
    const status = await mergeability(deps, loaded.key, repo, pull);
    json.mergeable = status.mergeable;
    json.mergeable_state = status.state;
    return sendJson(c, json);
  });

  api.patch("/repos/:owner/:repo/pulls/:number", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;
    const number = pullNumber(c);
    if (!number) return c.json({ message: "Not Found" }, 404);
    const body = await readJson(c);
    if (!body) return unprocessable(c, "A JSON body is required.");

    const repo = deps.store.repo(loaded.key);
    const current = findPull(repo, number);
    if (!current) return c.json({ message: "Not Found" }, 404);
    if (current.state === "merged" && body.state === "open") {
      return unprocessable(c, "A merged pull request cannot be reopened.");
    }

    const newBase = typeof body.base === "string" ? body.base : current.baseRef;
    const baseSha = newBase !== current.baseRef ? await branchSha(deps, loaded.key, newBase) : current.baseSha;
    if (!baseSha) return unprocessable(c, "The base branch does not exist.");

    const now = deps.now();
    // Normalised before the compare-and-set loop: `normaliseLabels` creates a label that
    // does not exist yet, and a retry would then collide with the record it just created.
    const labels =
      body.labels !== undefined
        ? normaliseLabels(deps, repo, loaded.key, stringList(body.labels))
        : undefined;
    const assignees = body.assignees !== undefined ? stringList(body.assignees) : undefined;

    const updated = mutatePull(repo, number, (pull) => {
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
    return sendJson(c, pullJson(deps, loaded.key, updated, repo));
  });

  api.get("/repos/:owner/:repo/pulls/:number/files", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;
    const number = pullNumber(c);
    if (!number) return c.json({ message: "Not Found" }, 404);

    const repo = deps.store.repo(loaded.key);
    const pull = findPull(repo, number);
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
          status: change.oldObjectId
            ? change.newObjectId
              ? "modified"
              : "removed"
            : "added",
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
    const pull = findPull(repo, number);
    if (!pull) return c.json({ message: "Not Found" }, 404);

    const refused = crossRepositoryRefusal(c, loaded.key, pull);
    if (refused) return refused;

    const bases = await deps.enroute.findMergeBases(loaded.key, pull.headSha, pull.baseSha);
    const base = bases.baseCommitIds[0] ?? pull.baseSha;
    const commits = [];
    let token = "";

    for (let page = 0; page < 3; page++) {
      const result = await deps.enroute.listCommits(loaded.key, pull.headSha, {
        limit: 100,
        pageToken: token,
      });
      for (const commit of result.commits) {
        if (commit.id === base) break;
        commits.push(commitJson(deps, loaded.key, commit));
      }
      if (result.commits.some((commit) => commit.id === base)) break;
      token = result.nextPageToken;
      if (!token) break;
    }

    return sendJson(c, commits);
  });

  api.get("/repos/:owner/:repo/pulls/:number/merge", async (c) => {
    const loaded = await loadRepo(c, deps, "read");
    if (loaded instanceof Response) return loaded;
    const number = pullNumber(c);
    if (!number) return c.json({ message: "Not Found" }, 404);

    const repo = deps.store.repo(loaded.key);
    const pull = findPull(repo, number);
    if (!pull) return c.json({ message: "Not Found" }, 404);
    const status = await mergeability(deps, loaded.key, repo, pull);

    return sendJson(c, {
      mergeable: status.mergeable,
      mergeable_state: status.state,
      merged: pull.state === "merged",
      message: status.message,
      requirements: status.requirements,
    });
  });

  api.put("/repos/:owner/:repo/pulls/:number/merge", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;
    const number = pullNumber(c);
    if (!number) return c.json({ message: "Not Found" }, 404);
    const body = (await readJson(c)) ?? {};

    const repo = deps.store.repo(loaded.key);
    const pull = findPull(repo, number);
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
  const reviewJson = (
    deps: ApiDeps,
    key: string,
    pullNumberValue: number,
    review: ReviewRecord,
  ) => ({
    id: numericId(review.id),
    node_id: nodeId("PullRequestReview", review.id),
    user: userJson(deps, review.author.login),
    body: review.body,
    state:
      review.state === "approved"
        ? "APPROVED"
        : review.state === "changes_requested"
          ? "CHANGES_REQUESTED"
          : "COMMENTED",
    html_url: htmlUrl(deps, `/${key}/pull/${pullNumberValue}#pullrequestreview-${numericId(review.id)}`),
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
    const items = repo.reviews
      .list()
      .filter((review) => review.pullNumber === number)
      .sort((left, right) => left.submittedAt - right.submittedAt);
    return sendJson(c, items.map((review) => reviewJson(deps, loaded.key, number, review)));
  });

  const requestedReviewers = (add: boolean) => async (c: ApiContext) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;
    const number = pullNumber(c);
    if (!number) return c.json({ message: "Not Found" }, 404);
    const repo = deps.store.repo(loaded.key);
    const pull = findPull(repo, number);
    if (!pull) return c.json({ message: "Not Found" }, 404);

    const body = await readJson(c);
    const reviewers = Array.isArray(body?.reviewers)
      ? body.reviewers.filter((login): login is string => typeof login === "string")
      : [];
    const teams = Array.isArray(body?.team_reviewers)
      ? body.team_reviewers.filter((id): id is string => typeof id === "string")
      : [];
    for (const team of teams) {
      if (!deps.store.teams.has(team)) {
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
    repo.pulls.put(updated, pull.version);
    return sendJson(c, pullJson(deps, loaded.key, updated, repo));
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
    const pull = findPull(repo, number);
    if (!pull) return c.json({ message: "Not Found" }, 404);

    const state =
      body.event === "APPROVE"
        ? "approved"
        : body.event === "REQUEST_CHANGES"
          ? "changes_requested"
          : "commented";
    const actor = actorFromClaims(loaded.claims, deps.publicUrl);
    const now = deps.now();
    const review: ReviewRecord = {
      id: crypto.randomUUID(),
      version: 1,
      pullNumber: number,
      author: actor,
      state,
      body: typeof body.body === "string" ? body.body : "",
      commitId: pull.headSha,
      submittedAt: now,
    };
    repo.reviews.put(review, 0);

    // A review answers the request: the reviewer leaves the waiting list, and so does a
    // team the reviewer belongs to.
    const waiting = (pull.requestedReviewers ?? []).filter((login) => login !== actor.login);
    const waitingTeams = (pull.requestedTeams ?? []).filter(
      (id) => !deps.store.teams.get(id)?.members.includes(actor.login),
    );
    if (
      waiting.length !== (pull.requestedReviewers ?? []).length ||
      waitingTeams.length !== (pull.requestedTeams ?? []).length
    ) {
      repo.pulls.put(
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
          ...(record.side === "LEFT" || record.side === "RIGHT"
            ? { side: record.side }
            : {}),
          body: record.body,
          createdAt: now,
        };
        repo.reviewComments.put(reviewComment, 0);
      }
    }

    notify(deps, {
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
    auditRequest(c, deps, {
      action: "review.submit",
      claims: loaded.claims,
      scope: loaded.key,
      target: `${loaded.key}#${number}`,
      detail: { review: state, commit_id: pull.headSha },
    });
    return sendJson(c, reviewJson(deps, loaded.key, number, review), 201);
  });

  const reviewCommentJson = (
    deps: ApiDeps,
    key: string,
    comment: ReviewCommentRecord,
  ) => ({
    id: numericId(comment.id),
    node_id: nodeId("PullRequestReviewComment", comment.id),
    url: apiUrl(deps, `/repos/${key}/pulls/comments/${numericId(comment.id)}`),
    html_url: htmlUrl(deps, `/${key}/pull/${comment.pullNumber}#discussion_r${numericId(comment.id)}`),
    pull_request_url: apiUrl(deps, `/repos/${key}/pulls/${comment.pullNumber}`),
    user: userJson(deps, comment.author.login),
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
    const items = deps.store
      .repo(loaded.key)
      .reviewComments.list()
      .filter((comment) => comment.pullNumber === number)
      .sort((left, right) => left.createdAt - right.createdAt);
    return sendJson(
      c,
      items.map((comment) => reviewCommentJson(deps, loaded.key, comment)),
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
    const pull = findPull(repo, number);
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
    repo.reviewComments.put(comment, 0);
    return sendJson(c, reviewCommentJson(deps, loaded.key, comment), 201);
  });

  api.delete("/repos/:owner/:repo/pulls/comments/:comment", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;
    const id = Number(c.req.param("comment"));
    const repo = deps.store.repo(loaded.key);
    const comment = repo.reviewComments
      .list()
      .find((candidate) => numericId(candidate.id) === id);
    if (!comment) return c.json({ message: "Not Found" }, 404);
    repo.reviewComments.delete(comment.id, comment.version);
    return c.body(null, 204);
  });
}
