import { reactionsFor, summariseReactions } from "../../../store/reactions";
import type { PullRecord, PullStats, RepoStore } from "../../../store/types";
import { labelJson } from "../issues";
import { log } from "../../../lib/logger";
import {
  apiUrl,
  computePullStats,
  hasCurrentCommitCount,
  hasCurrentStats,
  htmlUrl,
  iso,
  labelLookup,
  nameOf,
  nodeId,
  numericId,
  ownerOf,
  storePullStats,
  userJson,
  type ApiDeps,
  type JsonCache,
} from "../helpers";

import { repositoryStubVisibility } from "./shared";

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
export async function pullJson(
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
