import type { Context } from "hono";

import type { EnrouteClient } from "../../enroute/api/client";
import { EnrouteError } from "../../enroute/grpc/status";
import type { RepositoryRegistry } from "../../enroute/api/registry";
import type { TokenClaims } from "../../enroute/hooks/token";
import type { SessionService } from "../../auth/session";
import { runnerOnlyMessage, runnerProtocolPath, runnerScopeOf } from "../../auth/runner";
import type { Actor, AuditAction, RepositoryMeta, Store } from "../../store/types";
import { clientIp, clientUserAgent, recordAudit } from "../../lib/audit";
import { log } from "../../lib/logger";
import type { EnrouteRepository } from "../../enroute/api/repository";
import type { WebhookDispatcher } from "../../webhooks/deliver";
import type { MergeQueueService } from "../../policy/merge-queue";

export interface ApiDeps {
  enroute: EnrouteClient;
  store: Store;
  registry: RepositoryRegistry;
  publicUrl: string;
  /** Where JSON `url` fields point: `/api/v3` on the public host, or the API host. */
  apiBaseUrl: string;
  ghesVersion: string;
  tokenSecret: string | undefined;
  now: () => number;
  isRevoked?: (jti: string) => boolean;
  session?: SessionService;
  /** Fan-out for repository webhooks. Absent in API-only tests. */
  webhooks?: WebhookDispatcher;
  /** Serialized merge queue. Absent in API-only tests. */
  mergeQueue?: MergeQueueService;
  /**
   * Where a newly created group's membership comes from (D36). A deployment with an IdP
   * defaults to `idp`, so creating a group does not quietly change who may administer it;
   * a deployment without one defaults to `korrekt`, because then Korrekt is the identity
   * authority and there is nothing to defer to.
   */
  membershipDefault?: "idp" | "korrekt";
  /**
   * Envelope sender for notification email (D37). Absent means no SMTP is configured, and
   * then nothing is queued: a queue that can never be drained is just a growing log.
   */
  mailFrom?: string;
}

export type ApiEnv = {
  Variables: { claims: TokenClaims; access?: import("../../policy/access").Access };
};
export type ApiContext = Context<ApiEnv>;

export function ownerOf(key: string): string {
  return key.split("/")[0] ?? "";
}

export function nameOf(key: string): string {
  return key.split("/")[1] ?? key;
}

export function branchName(defaultBranch: string): string {
  return defaultBranch.replace(/^refs\/heads\//, "") || "main";
}

// Access answers live in one module (D36); these are the shapes the routes already use.
import {
  accessFromClaims,
  canRead as canReadAccess,
  canWrite as canWriteAccess,
  isAdmin as isAdminAccess,
  type Access,
} from "../../policy/access";
export { canRead as canReadAccess, canWrite as canWriteAccess } from "../../policy/access";
export type { Access } from "../../policy/access";

export const canWrite = canWriteAccess;
export const canRead = canReadAccess;
export const isAdmin = isAdminAccess;

/**
 * The caller's resolved access. The authentication middleware computes it once per
 * request from the claims and the store, because a Korrekt-managed group's roster can
 * change while a token is still valid.
 */
export function accessOf(c: ApiContext): Access {
  return c.get("access") ?? accessFromClaims(undefined, c.get("claims"));
}

export function actorFromClaims(claims: TokenClaims, publicUrl: string): Actor {
  const host = new URL(publicUrl).hostname;
  return {
    sub: claims.sub,
    login: claims.login,
    ...(claims.name ? { name: claims.name } : {}),
    email: claims.email ?? `${claims.login}@users.noreply.${host}`,
  };
}

/**
 * Record an audit entry for a request (D36).
 *
 * Every mutating route calls this with the claims it already holds. Address and agent
 * come from the request because the store has no idea who is connected; they are absent
 * rather than guessed when a proxy did not supply them.
 */
export function auditRequest(
  c: ApiContext,
  deps: ApiDeps,
  input: {
    action: AuditAction;
    claims?: TokenClaims | null;
    scope?: string;
    target?: string;
    detail?: Record<string, unknown>;
  },
): void {
  const claims = input.claims ?? c.get("claims");
  const header = (name: string) => c.req.header(name);
  recordAudit(deps.store, {
    at: deps.now(),
    actor: claims ? { sub: claims.sub, login: claims.login } : null,
    action: input.action,
    ...(input.scope ? { scope: input.scope } : {}),
    ...(input.target ? { target: input.target } : {}),
    ...(clientIp({ get: header }) ? { ip: clientIp({ get: header }) } : {}),
    ...(clientUserAgent({ get: header })
      ? { userAgent: clientUserAgent({ get: header }) }
      : {}),
    ...(input.detail ? { detail: input.detail } : {}),
  });
}

export function newRepositoryMeta(input: {
  key: string;
  defaultBranch: string;
  actor: Actor;
  now: number;
  description?: string;
  private?: boolean;
}): RepositoryMeta {
  return {
    id: input.key,
    key: input.key,
    description: input.description ?? "",
    homepage: "",
    topics: [],
    private: input.private ?? true,
    archived: false,
    defaultBranch: branchName(input.defaultBranch),
    createdAt: input.now,
    updatedAt: input.now,
    createdBy: input.actor,
    version: 1,
  };
}

function synthesizedMeta(
  key: string,
  repo: EnrouteRepository,
  now: number,
  claims: TokenClaims,
  publicUrl: string,
): RepositoryMeta {
  return {
    id: key,
    key,
    description: "",
    // A repository predating metadata is private until somebody says
    // otherwise. Defaulting to public would disclose it to every token.
    private: true,
    archived: false,
    defaultBranch: branchName(repo.defaultBranch),
    createdAt: repo.lastPush ?? now,
    updatedAt: repo.lastPush ?? now,
    createdBy: actorFromClaims(claims, publicUrl),
    version: 1,
  };
}

/** The metadata a route should use, without writing a synthetic record. */
export function metaFor(
  deps: ApiDeps,
  key: string,
  repo: EnrouteRepository,
  claims: TokenClaims,
): RepositoryMeta {
  return (
    deps.store.repositories.get(key) ??
    synthesizedMeta(key, repo, deps.now(), claims, deps.publicUrl)
  );
}

export interface LoadedRepo {
  key: string;
  owner: string;
  name: string;
  meta: RepositoryMeta;
  repo: EnrouteRepository;
  claims: TokenClaims;
}

export async function loadRepo(
  c: ApiContext,
  deps: ApiDeps,
  access: "read" | "write",
): Promise<LoadedRepo | Response> {
  const owner = c.req.param("owner") ?? "";
  const name = c.req.param("repo") ?? "";
  const key = `${owner}/${name}`;
  const claims = c.get("claims");
  const scope = runnerScopeOf(claims);

  if (scope.kind === "invalid") {
    // A claim we cannot read is not a person and not a scoped worker. Nothing widens.
    log.warn("request carried an unreadable runner claim", { key });
    return notFound(c, "Not Found");
  }

  if (scope.kind === "runner") {
    // D43: one repository, so every other key answers 404 — the same answer a repository
    // that does not exist gets, because a worker must not be able to map the forge by
    // watching 403s turn into 404s.
    if (scope.repo !== key) return notFound(c, "Not Found");

    // Its own repository, but a person's route: authenticated and not allowed, which is
    // what 403 says. Guessing at a 404 here would hide a repository the caller has just
    // named and can already read over Git. The allowed shapes are the runner protocol
    // (D41) and nothing else, and they are the same list `runnerRefusal` enforces, so a
    // route cannot widen the scope by forgetting to say what it is.
    if (!runnerProtocolPath(c.req.method, c.req.path, scope.repo)) {
      return forbidden(c, runnerOnlyMessage(scope.repo), "runner");
    }
  }

  let repo: EnrouteRepository;
  try {
    repo = await deps.enroute.getRepository(key);
  } catch (error) {
    if (error instanceof EnrouteError) {
      if (error.code === 5) {
        deps.registry.noteDeleted(key);
        return notFound(c, "Not Found");
      }
      // UNAVAILABLE/DEADLINE_EXCEEDED mean Enroute never answered. That is "I cannot
      // check", and answering it as 404 is how a forge outage becomes "repository not
      // found" on every page. 502 says the request was fine and the thing behind Korrekt
      // was not, which is the only claim this path can actually support.
      if (error.code === 14 || error.code === 4) {
        log.error("the Git backend could not be reached", { key, error });
        return upstreamUnavailable(c);
      }
    }
    throw error;
  }

  const meta = metaFor(deps, key, repo, claims);

  // A runner credential is granted by its claim, not by a group roster it does not have
  // (D43). Reaching here means the claim names this repository and the route is the
  // runner protocol, so neither the read nor the write check applies — including the
  // lease, which needs a write on the *job*, not on the repository.
  if (scope.kind === "runner") return { key, owner, name, meta, repo, claims };

  if (!canRead(accessOf(c), key, meta)) {
    // A private repository the caller may not read is indistinguishable from
    // one that does not exist, which is what GitHub does too.
    return notFound(c, "Not Found");
  }

  if (access === "write" && !canWrite(accessOf(c), key)) {
    // The permission travels as data as well as prose so a client that renders the
    // refusal (the web tier does) can name it without parsing an English sentence.
    return forbidden(c, "You do not have write access to this repository.", "push");
  }

  return { key, owner, name, meta, repo, claims };
}

/**
 * The refusal a runner credential meets on any route that is not the runner protocol (D43).
 *
 * `loadRepo` covers every repository route, but not every route is about a repository:
 * `/user`, `/search`, `/notifications` and `/admin` never call it, and a worker must not
 * reach them either. This is the one check they all pass through, mounted once by the
 * router, so no route has to know a worker exists.
 */
/**
 * The `owner/name` a `/repos/{owner}/{repo}/…` path addresses, when it addresses one. Used
 * only to decide whether a refusal may admit the repository exists.
 */
function repositoryInPath(path: string): string | undefined {
  const bare = path.replace(/^\/api\/v3(?=\/|$)/, "");
  const match = /^\/repos\/([^/]+)\/([^/]+)(?:\/|$)/.exec(bare);
  if (!match) return undefined;
  try {
    return `${decodeURIComponent(match[1] ?? "")}/${decodeURIComponent(match[2] ?? "")}`;
  } catch {
    return undefined;
  }
}

export function runnerRefusal(c: ApiContext): Response | undefined {
  const scope = runnerScopeOf(c.get("claims"));
  if (scope.kind === "person") return undefined;
  if (scope.kind === "invalid") return unauthorized(c);
  if (runnerProtocolPath(c.req.method, c.req.path, scope.repo)) return undefined;
  // A repository route for another repository answers exactly what it answers to anyone
  // without access: not found. Saying "forbidden" would confirm the repository exists to a
  // credential that has no business knowing.
  const addressed = repositoryInPath(c.req.path);
  if (addressed && addressed !== scope.repo) return c.json({ message: "Not Found" }, 404);
  return forbidden(c, runnerOnlyMessage(scope.repo), "runner");
}

/**
 * The repositories that record `key` as their parent.
 *
 * One pass over the projection, which is in memory (D7): a fork count is worth a scan of a
 * few hundred records, and a stored counter would be a second place to keep correct.
 */
function forksOf(deps: ApiDeps, key: string): RepositoryMeta[] {
  return deps.store.repositories.list().filter((meta) => meta.forkOf === key);
}

/** The parent of a fork, in the shape a client reads it, or null when there is none. */
function parentOf(deps: ApiDeps, meta: RepositoryMeta): Record<string, unknown> | null {
  if (!meta.forkOf) return null;
  const parent = deps.store.repositories.get(meta.forkOf);
  // A parent that no longer exists is not invented: the fork keeps working and says null.
  if (!parent) return null;
  const [owner, name] = meta.forkOf.split("/");
  if (!owner || !name) return null;
  return {
    id: numericId(meta.forkOf),
    node_id: nodeId("Repository", meta.forkOf),
    name,
    full_name: meta.forkOf,
    private: parent.private,
    html_url: htmlUrl(deps, `/${meta.forkOf}`),
    url: apiUrl(deps, `/repos/${meta.forkOf}`),
  };
}

export function iso(seconds: number | undefined): string {
  return new Date((seconds ?? 0) * 1000).toISOString();
}

/**
 * `iso` for webhook deliveries, which were written with a millisecond clock until that
 * was fixed. Reading them back as seconds put the delivery log in the year 58857; this
 * recognises the old shape instead of leaving a page of nonsense dates behind.
 */
export function isoDelivery(when: number): string {
  return iso(when > 100_000_000_000 ? Math.floor(when / 1000) : when);
}

export function numericId(value: string): number {
  const hex = new Bun.CryptoHasher("sha256").update(value).digest("hex");
  return Number.parseInt(hex.slice(0, 8), 16) % 2_000_000_000;
}

export function nodeId(kind: string, id: string | number): string {
  return new TextEncoder().encode(`${kind}${id}`).toBase64();
}

/** Hash-qualified when the person uploaded one, so a new face is a new URL. */
export function avatarUrl(deps: ApiDeps, login: string): string {
  const record = deps.store.avatars?.get(login);
  return htmlUrl(deps, `/avatars/${login}${record ? `?v=${record.hash}` : ""}`);
}

export function apiUrl(deps: ApiDeps, path: string): string {
  return `${deps.apiBaseUrl}${path}`;
}

export function htmlUrl(deps: ApiDeps, path: string): string {
  return `${deps.publicUrl}${path}`;
}

export function userJson(
  deps: ApiDeps,
  login: string,
  claims?: TokenClaims,
): Record<string, unknown> {
  const id = numericId(`user:${login}`);
  const url = apiUrl(deps, `/users/${login}`);
  // Presentation only: a profile never decides access (D5), so it is read here and
  // nowhere else.
  const profile = deps.store.users.get(login);

  return {
    login,
    id,
    node_id: nodeId("User", login),
    avatar_url: avatarUrl(deps, login),
    gravatar_id: "",
    url,
    html_url: htmlUrl(deps, `/${login}`),
    followers_url: `${url}/followers`,
    following_url: `${url}/following{/other_user}`,
    gists_url: `${url}/gists{/gist_id}`,
    starred_url: `${url}/starred{/owner}{/repo}`,
    subscriptions_url: `${url}/subscriptions`,
    organizations_url: `${url}/orgs`,
    repos_url: `${url}/repos`,
    events_url: `${url}/events{/privacy}`,
    received_events_url: `${url}/received_events`,
    type: "User",
    followers:
      deps.store.follows?.list().filter((edge) => edge.followee === login).length ?? 0,
    following:
      deps.store.follows?.list().filter((edge) => edge.follower === login).length ?? 0,
    site_admin: (claims?.groups ?? []).includes("korrekt:admin"),
    name: profile?.displayName || claims?.name || login,
    ...(claims?.email ? { email: claims.email } : {}),
    ...(profile?.bio ? { bio: profile.bio } : {}),
    ...(profile?.location ? { location: profile.location } : {}),
    ...(profile?.website ? { blog: profile.website } : {}),
    ...(profile?.pronouns ? { pronouns: profile.pronouns } : {}),
  };
}

export function viewerJson(
  deps: ApiDeps,
  claims: TokenClaims,
): Record<string, unknown> {
  return {
    ...userJson(deps, claims.login, claims),
    company: null,
    blog: "",
    location: null,
    email: claims.email ?? null,
    hireable: null,
    bio: null,
    twitter_username: null,
    public_repos: 0,
    public_gists: 0,
    followers:
      deps.store.follows?.list().filter((edge) => edge.followee === claims.login).length ?? 0,
    following:
      deps.store.follows?.list().filter((edge) => edge.follower === claims.login).length ?? 0,
    created_at: iso(claims.iat ?? deps.now()),
    updated_at: iso(claims.iat ?? deps.now()),
    private_gists: 0,
    total_private_repos: 0,
    owned_private_repos: 0,
    disk_usage: 0,
    collaborators: 0,
    two_factor_authentication: false,
    plan: { name: "free", space: 976562499, collaborators: 0, private_repos: 10000 },
  };
}

export function repositoryJson(
  deps: ApiDeps,
  meta: RepositoryMeta,
  repo: EnrouteRepository,
  claims: TokenClaims,
  access?: Access,
): Record<string, unknown> {
  const key = meta.key;
  const base = apiUrl(deps, `/repos/${key}`);
  const write = canWrite(access ?? accessFromClaims(deps.store, claims), key);
  const push = repo.lastPush ?? meta.updatedAt;
  // Counters are derived from the projection on every read: there is one writer (D7), so
  // there is nothing to cache and nothing to drift.
  const bucket = deps.store.repo(key);
  const stargazers = bucket.stars.list().length;
  const subscribers = bucket.watches.list().length;
  const openIssues =
    bucket.issues.list().filter((issue) => issue.state === "open").length +
    bucket.pulls.list().filter((pull) => pull.state === "open").length;

  return {
    id: numericId(`repo:${key}`),
    node_id: nodeId("Repository", key),
    name: nameOf(key),
    full_name: key,
    private: meta.private,
    owner: userJson(deps, ownerOf(key), claims),
    html_url: htmlUrl(deps, `/${key}`),
    description: meta.description,
    homepage: meta.homepage ?? "",
    topics: meta.topics ?? [],
    // A fork records its parent on itself, so the relationship is read here rather than in
    // each route that embeds a repository.
    fork: meta.forkOf !== undefined,
    url: base,
    forks_url: `${base}/forks`,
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
    has_projects: false,
    has_downloads: true,
    has_wiki: false,
    has_pages: false,
    has_discussions: false,
    forks_count: forksOf(deps, key).length,
    mirror_url: meta.mirror ? meta.mirror.upstream : null,
    archived: meta.archived,
    disabled: false,
    open_issues_count: openIssues,
    license: null,
    allow_forking: true,
    is_template: false,
    web_commit_signoff_required: false,
    visibility: meta.private ? "private" : "public",
    forks: forksOf(deps, key).length,
    // The parent, when this is a fork. Null rather than absent, because a client reading
    // `parent.full_name` should get a null and not fall over.
    parent: parentOf(deps, meta),
    open_issues: openIssues,
    watchers: stargazers,
    default_branch: meta.defaultBranch,
    permissions: {
      admin: write,
      maintain: write,
      push: write,
      triage: write,
      pull: true,
    },
    organization: undefined,
    source: null,
    network_count: forksOf(deps, key).length,
    subscribers_count: subscribers,
    // GitHub exposes the viewer's star only through GraphQL's `viewerHasStarred`. The web
    // UI needs it on the same fetch as the repository, so it rides along here — but only
    // for a real viewer: absent means "nobody to star as", not "not starred".
    ...(claims.login
      ? {
          viewer_starred: bucket.stars.has(claims.login),
          viewer_watching: bucket.watches.has(claims.login),
          // Forking needs somewhere to put the fork: a namespace the caller may write to
          // that is not the repository's own, which is what the API refuses with a 422.
          viewer_can_fork:
            canWrite(accessFromClaims(deps.store, claims), `${claims.login}/${nameOf(key)}`) &&
            claims.login !== ownerOf(key),
        }
      : {}),
  };
}

export function sendJson(
  c: ApiContext,
  value: unknown,
  status = 200,
): Response {
  const body = JSON.stringify(value);
  const tag = `"${new Bun.CryptoHasher("sha256").update(body).digest("hex").slice(0, 32)}"`;

  if (c.req.header("if-none-match") === tag) {
    return c.newResponse(null, 304, { ETag: tag });
  }

  return c.newResponse(body, status as never, {
    "content-type": "application/json; charset=utf-8",
    ETag: tag,
  });
}

export function apiError(
  c: ApiContext,
  status: number,
  message: string,
  extra: Record<string, unknown> = {},
): Response {
  return c.newResponse(
    JSON.stringify({
      message,
      documentation_url: "https://docs.github.com/rest",
      ...extra,
    }),
    status as never,
    { "content-type": "application/json; charset=utf-8" },
  );
}

/**
 * The status for "the thing behind me did not answer".
 *
 * 502 belongs to the proxy that could not reach its upstream, which is exactly what
 * happens when Enroute is down: the request was fine, the forge was not. It is kept
 * distinct from 404 ("there is no such repository") and from 500 ("Korrekt could not
 * understand an answer it did receive"), because a page has to say which it is.
 */
export const UPSTREAM_UNAVAILABLE = 502;

export function upstreamUnavailable(
  c: ApiContext,
  message = "The Git backend could not be reached",
): Response {
  return apiError(c, UPSTREAM_UNAVAILABLE, message);
}

export function unauthorized(c: ApiContext): Response {
  c.header("WWW-Authenticate", 'Bearer realm="korrekt"');
  c.header("X-OAuth-Scopes", "repo, read:user, user:email");
  return apiError(c, 401, "Requires authentication");
}

export function forbidden(
  c: ApiContext,
  message = "Forbidden",
  permission?: string,
): Response {
  return apiError(
    c,
    403,
    message,
    permission === undefined ? {} : { permission },
  );
}

export function notFound(c: ApiContext, message = "Not Found"): Response {
  return apiError(c, 404, message);
}

export function unprocessable(c: ApiContext, message: string): Response {
  return apiError(c, 422, message);
}

export interface Page {
  page: number;
  perPage: number;
}

export function pagination(c: ApiContext): Page {
  const page = Math.max(1, Math.floor(Number(c.req.query("page") ?? "1")) || 1);
  const requested = Math.floor(Number(c.req.query("per_page") ?? "30")) || 30;
  const perPage = Math.min(100, Math.max(1, requested));
  return { page, perPage };
}

export function paginate<T>(items: T[], page: Page): T[] {
  const start = (page.page - 1) * page.perPage;
  return items.slice(start, start + page.perPage);
}

/** `Link` pagination, which is how `gh` follows a list. */
export function setLink(c: ApiContext, total: number, page: Page): void {
  const links: string[] = [];
  const url = new URL(c.req.url);

  const link = (target: number, rel: string): string => {
    const next = new URL(url);
    next.searchParams.set("page", String(target));
    next.searchParams.set("per_page", String(page.perPage));
    return `<${next.toString()}>; rel="${rel}"`;
  };

  const last = Math.max(1, Math.ceil(total / page.perPage));
  if (page.page < last) links.push(link(page.page + 1, "next"), link(last, "last"));
  if (page.page > 1) links.push(link(1, "first"), link(page.page - 1, "prev"));

  if (links.length > 0) c.header("Link", links.join(", "));
}

/** Resolve a branch, tag or commit id to a commit id. */
export async function resolveRef(
  deps: ApiDeps,
  key: string,
  ref?: string,
): Promise<{ name: string; sha: string } | undefined> {
  const { refs, defaultBranch } = await deps.enroute.listRefs(key);
  // Korrekt's record wins over Enroute's HEAD: Enroute reads a default branch only when it
  // creates the repository and cannot be told a different one afterwards, so a mirror that
  // adopted the upstream's branch would read its own HEAD as a ref that is not there.
  const recorded = deps.store.repositories.get(key)?.defaultBranch;
  const fallback = (recorded ?? defaultBranch).replace(/^refs\/heads\//, "");
  const wanted = ref && ref !== "" ? ref : fallback;

  const found = refs.find(
    (candidate) =>
      candidate.name === `refs/heads/${wanted}` ||
      candidate.name === `refs/tags/${wanted}`,
  );
  if (found) return { name: wanted, sha: found.objectId };

  if (/^[0-9a-f]{40}$|^[0-9a-f]{64}$/.test(wanted)) {
    return { name: wanted, sha: wanted };
  }

  return undefined;
}

export async function readCommit(
  deps: ApiDeps,
  key: string,
  sha: string,
) {
  const result = await deps.enroute.listCommits(key, sha, { limit: 1 });
  return result.commits[0];
}

export async function readTree(
  deps: ApiDeps,
  key: string,
  sha: string,
) {
  return deps.enroute.listTree(key, sha);
}

export function commitTimestamp(commit: {
  author: { timestamp?: number };
  committer: { timestamp?: number };
}): number {
  return commit.committer.timestamp ?? commit.author.timestamp ?? 0;
}

export function commitMessage(commit: { summary: string; body: string }): string {
  return commit.body ? `${commit.summary}\n\n${commit.body}` : commit.summary;
}

export function identityJson(identity: {
  name: string;
  email: string;
  timestamp?: number;
}): { name: string; email: string; date: string } {
  return {
    name: identity.name,
    email: identity.email,
    date: iso(identity.timestamp),
  };
}

export function statusOf(change: {
  oldObjectId?: string;
  newObjectId?: string;
}): "added" | "removed" | "modified" {
  if (!change.oldObjectId) return "added";
  if (!change.newObjectId) return "removed";
  return "modified";
}
