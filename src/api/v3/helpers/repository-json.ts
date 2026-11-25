import type { TokenClaims } from "../../../enroute/hooks/token";
import type { Collection, RepositoryMeta, Versioned } from "../../../store/types";
import { visibilityOf } from "../../../store/types";
import {
  accessFromClaims,
  canAdminister as canAdministerAccess,
  type Access,
} from "../../../policy/access";
import type { EnrouteRepository } from "../../../enroute/api/repository";

import { canWrite, nameOf, ownerOf } from "./access";
import { type ApiDeps } from "./deps";
import { apiUrl, htmlUrl, iso, nodeId, numericId } from "./format";
import { userJson } from "./users";

/**
 * How many records hold one state, as a count when the store can answer one.
 *
 * Listing both collections to count what was open is what made a page of the repository
 * list cost ~800 ms at an imported volume (performance.md); the scan stays only for a
 * store that cannot narrow.
 */
async function countState<T extends Versioned & { state?: string }>(
  collection: Collection<T>,
  state: string,
): Promise<number> {
  if (collection.count) return collection.count({ state });
  return (await collection.list()).filter((record) => record.state === state).length;
}

export async function repositoryJson(
  deps: ApiDeps,
  meta: RepositoryMeta,
  repo: EnrouteRepository,
  claims: TokenClaims,
  access?: Access,
): Promise<Record<string, unknown>> {
  const key = meta.key;
  const base = apiUrl(deps, `/repos/${key}`);
  const resolvedAccess = access ?? (await accessFromClaims(deps.store, claims));
  const write = canWrite(resolvedAccess, key);
  // GitHub's roles are a fixed ladder (0005), and `write` is not `admin`. Reporting the
  // two as the same field made every collaborator an administrator to `gh` and to
  // editors; `admin` is the group or team that actually administers this repository.
  const administer = canAdministerAccess(resolvedAccess, key);
  const push = repo.lastPush ?? meta.updatedAt;
  // Counts are queries now, not a projection (0007): the store answers, nothing caches.
  const bucket = deps.store.repo(key);
  const [stargazers, subscribers, openIssueCount, openPullCount] = await Promise.all([
    bucket.stars.size(),
    bucket.watches.size(),
    countState(bucket.issues, "open"),
    countState(bucket.pulls, "open"),
  ]);
  const openIssues = openIssueCount + openPullCount;
  const visibility = visibilityOf(meta);

  return {
    id: numericId(`repo:${key}`),
    node_id: nodeId("Repository", key),
    name: nameOf(key),
    full_name: key,
    // `private` is true for every state but public; `visibility` is the ladder itself,
    // and it is answered below beside the other settings GitHub groups it with.
    private: visibility !== "public",
    owner: await userJson(deps, ownerOf(key), claims),
    html_url: htmlUrl(deps, `/${key}`),
    description: meta.description,
    homepage: meta.homepage ?? "",
    topics: meta.topics ?? [],
    fork: false,
    url: base,
    keys_url: `${base}/keys{/key_id}`,
    collaborators_url: `${base}/collaborators{/collaborator}`,
    teams_url: `${base}/teams`,
    hooks_url: `${base}/hooks`,
    issue_events_url: `${base}/issues/events{/number}`,
    events_url: `${base}/events`,
    assignees_url: `${base}/assignees{/user}`,
    branches_url: `${base}/branches{/branch}`,
    tags_url: `${base}/tags`,
    blobs_url: `${base}/git/blobs{/sha}`,
    git_tags_url: `${base}/git/tags{/sha}`,
    git_refs_url: `${base}/git/refs{/sha}`,
    trees_url: `${base}/git/trees{/sha}`,
    statuses_url: `${base}/statuses/{sha}`,
    languages_url: `${base}/languages`,
    stargazers_url: `${base}/stargazers`,
    contributors_url: `${base}/contributors`,
    subscribers_url: `${base}/subscribers`,
    subscription_url: `${base}/subscription`,
    commits_url: `${base}/commits{/sha}`,
    git_commits_url: `${base}/git/commits{/sha}`,
    comments_url: `${base}/comments{/number}`,
    issue_comment_url: `${base}/issues/comments{/number}`,
    contents_url: `${base}/contents/{+path}`,
    compare_url: `${base}/compare/{base}...{head}`,
    merges_url: `${base}/merges`,
    archive_url: `${base}/{archive_format}{/ref}`,
    downloads_url: `${base}/downloads`,
    issues_url: `${base}/issues{/number}`,
    pulls_url: `${base}/pulls{/number}`,
    milestones_url: `${base}/milestones{/number}`,
    notifications_url: `${base}/notifications{?since,all,participating}`,
    labels_url: `${base}/labels{/name}`,
    releases_url: `${base}/releases{/id}`,
    deployments_url: `${base}/deployments`,
    created_at: iso(meta.createdAt),
    updated_at: iso(meta.updatedAt),
    pushed_at: iso(push),
    git_url: `${deps.publicUrl}/${key}.git`,
    ssh_url: "",
    clone_url: `${deps.publicUrl}/${key}.git`,
    svn_url: htmlUrl(deps, `/${key}`),
    size: 0,
    stargazers_count: stargazers,
    watchers_count: stargazers,
    language: null,
    has_issues: true,
    has_projects: true,
    has_downloads: true,
    has_wiki: false,
    has_pages: false,
    has_discussions: false,
    // Settings GitHub answers with booleans and `gh` treats as unknown when null. These
    // describe what this forge actually does (0020: squash is the only merge), so a client
    // that reads `allow_merge_commit` to enable a menu enables nothing.
    has_pull_requests: true,
    allow_squash_merge: true,
    allow_merge_commit: false,
    allow_rebase_merge: false,
    // No auto-merge and no "update branch" endpoint exists; a false here is the honest
    // answer rather than a promise the server would refuse.
    allow_auto_merge: false,
    allow_update_branch: false,
    // A merge never deletes the head branch — only closing a proposal deletes its branch
    // (0056) — so this describes the default and nothing here would change it.
    delete_branch_on_merge: false,
    // A squash commit is titled after the pull request and its body is the trailer
    // `squashMerge` writes. The merge-commit fields are moot: no merge commit is produced.
    merge_commit_message: "PR_TITLE",
    squash_merge_commit_title: "PR_TITLE",
    squash_merge_commit_message: "PR_BODY",
    forks_count: 0,
    mirror_url: meta.mirror ? meta.mirror.upstream : null,
    archived: meta.archived,
    disabled: false,
    open_issues_count: openIssues,
    license: null,
    allow_forking: false,
    is_template: false,
    web_commit_signoff_required: false,
    visibility,
    forks: 0,
    // No fork network (0049), so there is never a parent. Null rather than absent, because a
    // client reading `parent.full_name` should get a null and not fall over.
    parent: null,
    open_issues: openIssues,
    watchers: stargazers,
    default_branch: meta.defaultBranch,
    permissions: {
      admin: administer,
      maintain: administer,
      push: write,
      triage: write,
      pull: true,
    },
    organization: undefined,
    source: null,
    network_count: 0,
    subscribers_count: subscribers,
    // GitHub exposes the viewer's star only through GraphQL's `viewerHasStarred`. The web
    // UI needs it on the same fetch as the repository, so it rides along here — but only
    // for a real viewer: absent means "nobody to star as", not "not starred".
    ...(claims.login
      ? {
          // Awaited, not embedded: a Promise in an object literal serialises as `{}`,
          // and a client reads that as "starred".
          viewer_starred: await bucket.stars.has(claims.login),
          viewer_watching: await bucket.watches.has(claims.login),
        }
      : {}),
  };
}
