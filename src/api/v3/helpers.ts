import type { Context } from "hono";

import type { EnrouteClient } from "../../enroute/api/client";
import { EnrouteError } from "../../enroute/grpc/status";
import type { RepositoryRegistry } from "../../enroute/api/registry";
import type { TokenClaims } from "../../enroute/hooks/token";
import type { SessionService } from "../../auth/session";
import { runnerOnlyMessage, runnerProtocolPath, runnerScopeOf } from "../../auth/runner";
import type {
  Actor,
  AuditAction,
  Collection,
  FollowRecord,
  LabelRecord,
  PullRecord,
  PullStats,
  RepoStore,
  RepositoryMeta,
  Store,
  TokenRegistry,
  ApiUsageStore,
  Versioned,
  Visibility,
} from "../../store/types";
import { isVisibility, visibilityOf } from "../../store/types";
import type { SqlStatement } from "../../store/sql";
import {
  buildAuditRecord,
  clientIp,
  clientUserAgent,
  recordAudit,
  type AuditInput,
} from "../../lib/audit";
import { auditStatement } from "../../store/sql-store";
import { TOKEN_SCOPES } from "../../auth/scopes";
import { ConflictError } from "../../store/jsonl";
import { log } from "../../lib/logger";
import type { EnrouteRepository } from "../../enroute/api/repository";
import type { WebhookDispatcher } from "../../webhooks/deliver";
import type { MergeQueueService } from "../../policy/merge-queue";
import { renderChanges } from "./diffs";
import { acceptedScopes } from "./scopes";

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
  isRevoked?: (jti: string) => boolean | Promise<boolean>;
  /** Personal access tokens (0067). Absent where only signed credentials are expected. */
  tokens?: TokenRegistry;
  /** API budgets (0069). Absent on the JSONL double; the router then keeps them in memory. */
  usage?: ApiUsageStore;
  session?: SessionService;
  /** Fan-out for repository webhooks. Absent in API-only tests. */
  webhooks?: WebhookDispatcher;
  /** Serialized merge queue. Absent in API-only tests. */
  mergeQueue?: MergeQueueService;
  /**
   * The approval rule rows. Derived from the store's rqlite endpoint when absent, which is
   * right for a deployment and wrong for a test that owns its own database.
   */
  approvalRules?: import("../../policy/approval-rules").ApprovalRuleStore;
  /**
   * Whether a provider picture may be fetched from a private address. Off by default:
   * the URL comes from an identity claim, not from configuration (0061).
   */
  allowPrivateAvatars?: boolean;
  /**
   * The store's own health, as its server reports it (rqlite's `/status`). Absent in
   * tests and on the JSONL double, which has no cluster to be unhealthy.
   */
  storeStatus?: () => Promise<Record<string, unknown>>;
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
  Variables: {
    claims: TokenClaims;
    access?: import("../../policy/access").Access;
    /** How the caller proved itself (0069); a session is not scope-limited. */
    credential?: import("../../auth/authenticate").CredentialKind;
    /** A personal access token's scopes. Undefined for a session, a machine or anonymity. */
    scopes?: string[];
  };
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
  canAdminister as canAdministerAccess,
  canRead as canReadAccess,
  canWrite as canWriteAccess,
  isAdmin as isAdminAccess,
  type Access,
} from "../../policy/access";
export {
  canAdminister as canAdministerAccess,
  canRead as canReadAccess,
  canWrite as canWriteAccess,
} from "../../policy/access";
export type { Access } from "../../policy/access";

export const canWrite = canWriteAccess;
export const canRead = canReadAccess;
export const canAdminister = canAdministerAccess;
export const isAdmin = isAdminAccess;

/**
 * The caller's resolved access. The authentication middleware computes it once per
 * request from the claims and the store, because a Korrekt-managed group's roster can
 * change while a token is still valid.
 */
export async function accessOf(c: ApiContext): Promise<Access> {
  const resolved = c.get("access");
  if (resolved) return await resolved;
  return await accessFromClaims(undefined, c.get("claims"));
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
/**
 * The atomic pair: a change and the record of it, in one transaction (0038).
 *
 * On the SQL store this is a single rqlite batch, so a mutation that cannot be recorded
 * cannot land. The JSONL double used by route tests has no batch, so it does the two
 * writes in order — the double is for logic, not for proving atomicity.
 */
interface AtomicCollection<T extends Versioned> {
  putWith(record: T, expectedVersion: number | undefined, extra: SqlStatement[]): Promise<T>;
  deleteWith(id: string, expectedVersion: number | undefined, extra: SqlStatement[]): Promise<void>;
}

function isAtomic<T extends Versioned>(
  collection: Collection<T>,
): collection is Collection<T> & AtomicCollection<T> {
  return typeof (collection as unknown as AtomicCollection<T>).putWith === "function";
}

export interface MutationAudit {
  action: AuditAction;
  claims?: TokenClaims | null;
  /** Explicit scope, when the collection does not carry the repository itself. */
  scope?: string;
  target?: string;
  detail?: Record<string, unknown>;
}

function mutationAuditInput(c: ApiContext, deps: ApiDeps, input: MutationAudit): AuditInput {
  const claims = input.claims ?? c.get("claims");
  const header = (name: string) => c.req.header(name);
  const ip = clientIp({ get: header });
  const userAgent = clientUserAgent({ get: header });
  return {
    at: deps.now(),
    actor: claims ? { sub: claims.sub, login: claims.login } : null,
    action: input.action,
    ...(input.scope ? { scope: input.scope } : {}),
    ...(input.target ? { target: input.target } : {}),
    ...(ip ? { ip } : {}),
    ...(userAgent ? { userAgent } : {}),
    ...(input.detail ? { detail: input.detail } : {}),
  };
}

export async function putWithAudit<T extends Versioned>(
  c: ApiContext,
  deps: ApiDeps,
  collection: Collection<T>,
  record: T,
  expectedVersion: number | undefined,
  audit: MutationAudit,
): Promise<T> {
  return await putWithAuditInput(
    deps,
    collection,
    record,
    expectedVersion,
    mutationAuditInput(c, deps, audit),
  );
}

/**
 * The same atomic pair with the audit entry already built.
 *
 * REST derives the entry from a Hono context; a GraphQL mutation has no such object, and
 * a repository created over one must still write the record REST writes. Sharing this
 * function is what keeps the two from drifting into two audit formats.
 */
export async function putWithAuditInput<T extends Versioned>(
  deps: Pick<ApiDeps, "store">,
  collection: Collection<T>,
  record: T,
  expectedVersion: number | undefined,
  input: AuditInput,
): Promise<T> {
  if (isAtomic(collection)) {
    const entry = buildAuditRecord(input);
    return await collection.putWith(record, expectedVersion, [auditStatement(entry)]);
  }
  const written = await collection.put(record, expectedVersion);
  await recordAudit(deps.store, input);
  return written;
}

export async function deleteWithAudit<T extends Versioned>(
  c: ApiContext,
  deps: ApiDeps,
  collection: Collection<T>,
  id: string,
  expectedVersion: number | undefined,
  audit: MutationAudit,
): Promise<void> {
  if (isAtomic(collection)) {
    const entry = buildAuditRecord(mutationAuditInput(c, deps, audit));
    await collection.deleteWith(id, expectedVersion, [auditStatement(entry)]);
    return;
  }
  await collection.delete(id, expectedVersion);
  await recordAudit(deps.store, mutationAuditInput(c, deps, audit));
}

export async function auditRequest(
  c: ApiContext,
  deps: ApiDeps,
  input: {
    action: AuditAction;
    claims?: TokenClaims | null;
    scope?: string;
    target?: string;
    detail?: Record<string, unknown>;
  },
): Promise<void> {
  const claims = input.claims ?? c.get("claims");
  const header = (name: string) => c.req.header(name);
  await recordAudit(deps.store, {
    at: deps.now(),
    actor: claims ? { sub: claims.sub, login: claims.login } : null,
    action: input.action,
    ...(input.scope ? { scope: input.scope } : {}),
    ...(input.target ? { target: input.target } : {}),
    ...(clientIp({ get: header }) ? { ip: clientIp({ get: header }) } : {}),
    ...(clientUserAgent({ get: header }) ? { userAgent: clientUserAgent({ get: header }) } : {}),
    ...(input.detail ? { detail: input.detail } : {}),
  });
}

/**
 * The visibility a create or edit asked for. `visibility` is 0073's field; `private` is
 * what a client written before it sends, and it still means what it meant: false is
 * public, true is "the owning group may read it".
 */
export function visibilityFromBody(
  body: Record<string, unknown>,
  fallback: Visibility,
): Visibility {
  if (isVisibility(body.visibility)) return body.visibility;
  if (typeof body.private === "boolean") return body.private ? "organisation" : "public";
  return fallback;
}

export function newRepositoryMeta(input: {
  key: string;
  defaultBranch: string;
  actor: Actor;
  now: number;
  description?: string;
  visibility?: Visibility;
  private?: boolean;
}): RepositoryMeta {
  const visibility = input.visibility ?? (input.private === false ? "public" : "organisation");
  return {
    id: input.key,
    key: input.key,
    description: input.description ?? "",
    homepage: "",
    topics: [],
    // The ladder is the record; `private` is answered from it so a reader written before
    // 0073 — or a rollback — still sees the same reach.
    visibility,
    private: visibility !== "public",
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
    // A repository predating metadata is closed to the owning group until somebody says
    // otherwise. Defaulting to public would disclose it to every token.
    visibility: "organisation",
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
export async function metaFor(
  deps: ApiDeps,
  key: string,
  repo: EnrouteRepository,
  claims: TokenClaims,
): Promise<RepositoryMeta> {
  return (
    (await deps.store.repositories.get(key)) ??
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

  const meta = await metaFor(deps, key, repo, claims);

  // A runner credential is granted by its claim, not by a group roster it does not have
  // (D43). Reaching here means the claim names this repository and the route is the
  // runner protocol, so neither the read nor the write check applies — including the
  // lease, which needs a write on the *job*, not on the repository.
  if (scope.kind === "runner") return { key, owner, name, meta, repo, claims };

  if (!canRead(await accessOf(c), key, meta)) {
    // A private repository the caller may not read is indistinguishable from
    // one that does not exist, which is what GitHub does too.
    return notFound(c, "Not Found");
  }

  if (access === "write" && !canWrite(await accessOf(c), key)) {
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
export async function avatarUrl(deps: ApiDeps, login: string): Promise<string> {
  const record = await deps.store.avatars?.get(login);
  return htmlUrl(deps, `/avatars/${login}${record ? `?v=${record.hash}` : ""}`);
}

export function apiUrl(deps: ApiDeps, path: string): string {
  return `${deps.apiBaseUrl}${path}`;
}

export function htmlUrl(deps: ApiDeps, path: string): string {
  return `${deps.publicUrl}${path}`;
}

/**
 * Reads one list response can do once instead of once per row.
 *
 * A page of a hundred issues names perhaps five people, a handful of labels and one
 * comment list. Reading them per row turns one page into a thousand strong reads, and a
 * strong read is a Raft round trip that the store answers one at a time (D7) — the page
 * then takes seconds and holds every other request behind it. The cache is created per
 * response and never shared, so a stale answer cannot outlive the request that made it.
 */
export interface JsonCache {
  users: Map<string, Promise<Record<string, unknown>>>;
  labels?: Promise<Map<string, LabelRecord>>;
  follows?: Promise<FollowRecord[]>;
}

export function newJsonCache(): JsonCache {
  return { users: new Map() };
}

/** The repository's labels by name, fetched at most once per response. */
export function labelLookup(
  repo: RepoStore,
  cache?: JsonCache,
): Promise<Map<string, LabelRecord>> | undefined {
  if (!cache) return undefined;
  return (cache.labels ??= repo.labels
    .list()
    .then((rows) => new Map(rows.map((row) => [row.name, row]))));
}

function followsOf(deps: ApiDeps, cache?: JsonCache) {
  if (!deps.store.follows) return Promise.resolve<FollowRecord[]>([]);
  if (!cache) return deps.store.follows.list();
  return (cache.follows ??= deps.store.follows.list());
}

export async function userJson(
  deps: ApiDeps,
  login: string,
  claims?: TokenClaims,
  cache?: JsonCache,
): Promise<Record<string, unknown>> {
  // Two callers can ask about one login with different claims (the author carries their
  // own; an assignee carries none), and those two documents differ, so the key names both.
  const memo = cache ? `${login}\u0000${claims?.sub ?? ""}` : undefined;
  if (cache && memo) {
    const hit = cache.users.get(memo);
    if (hit) return hit;
    const built = buildUserJson(deps, login, claims, cache);
    cache.users.set(memo, built);
    return built;
  }
  return buildUserJson(deps, login, claims, cache);
}

async function buildUserJson(
  deps: ApiDeps,
  login: string,
  claims: TokenClaims | undefined,
  cache: JsonCache | undefined,
): Promise<Record<string, unknown>> {
  const id = numericId(`user:${login}`);
  const url = apiUrl(deps, `/users/${login}`);
  // Presentation only: a profile never decides access (D5), so it is read here and
  // nowhere else.
  const profile = await deps.store.users.get(login);
  const follows = await followsOf(deps, cache);

  return {
    login,
    id,
    node_id: nodeId("User", login),
    // Awaited: a Promise in a payload serialises as {} and a client reads that as a
    // broken avatar, not as an error.
    avatar_url: await avatarUrl(deps, login),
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
    followers: follows.filter((edge) => edge.followee === login).length,
    following: follows.filter((edge) => edge.follower === login).length,
    site_admin: (claims?.groups ?? []).includes("korrekt:admin"),
    name: profile?.displayName || claims?.name || login,
    ...(claims?.email ? { email: claims.email } : {}),
    ...(profile?.bio ? { bio: profile.bio } : {}),
    ...(profile?.location ? { location: profile.location } : {}),
    ...(profile?.website ? { blog: profile.website } : {}),
    ...(profile?.pronouns ? { pronouns: profile.pronouns } : {}),
  };
}

export async function viewerJson(
  deps: ApiDeps,
  claims: TokenClaims,
): Promise<Record<string, unknown>> {
  return {
    ...(await userJson(deps, claims.login, claims)),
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
      (await deps.store.follows?.list())?.filter((edge) => edge.followee === claims.login).length ??
      0,
    following:
      (await deps.store.follows?.list())?.filter((edge) => edge.follower === claims.login).length ??
      0,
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

/** The part of a pull request a size is measured for. */
export type MeasuredPull = Pick<PullRecord, "number" | "headSha" | "baseSha"> & {
  headRepo?: string | undefined;
};

/**
 * How far the commit walk reads: three pages of a hundred, the same bound the REST
 * `/pulls/:n/commits` route has always had. Nothing here pages further, because a list
 * endpoint must not turn one store read into an unbounded history walk.
 */
const COMMIT_WALK_PAGE = 100;
const COMMIT_WALK_PAGES = 3;

/**
 * Commits the base lacks, or `undefined` when the bounded walk never reached the base.
 *
 * Returned undefined — not the page count — for a history longer than the bound: a cap
 * presented as the total is exactly the "confident number nobody measured" this module
 * refuses elsewhere. Undefined means "not counted", and the caller answers `null`.
 */
async function countCommitsAhead(
  enroute: Pick<EnrouteClient, "listCommits">,
  key: string,
  headSha: string,
  baseSha: string,
): Promise<number | undefined> {
  // A client fake without the call cannot be asked; that is "unknown", not zero.
  if (typeof enroute.listCommits !== "function") return undefined;
  let token = "";
  let count = 0;
  for (let page = 0; page < COMMIT_WALK_PAGES; page++) {
    const result = await enroute.listCommits(key, headSha, {
      limit: COMMIT_WALK_PAGE,
      pageToken: token,
    });
    for (const commit of result.commits) {
      if (commit.id === baseSha) return count;
      count++;
    }
    token = result.nextPageToken;
    if (!token) return undefined;
  }
  return undefined;
}

/**
 * The totals for one head/base pair, or `undefined` when there are none to claim.
 *
 * Undefined is a real answer: a head in another repository cannot be diffed here, and an
 * Enroute failure is "I could not measure", not "nothing changed". Callers answer `null`
 * for the three integers in that case, because a confident zero is indistinguishable from
 * an unmeasured pull and `gh pr list --json additions` printed it for every pull nobody
 * had opened. `commits` follows the same rule: a walk that did not reach the base leaves
 * the field absent rather than reporting the walk's cap as the count.
 */
export async function computePullStats(
  enroute: Pick<EnrouteClient, "findMergeBases" | "diffCommit" | "getObject" | "listCommits">,
  key: string,
  pull: MeasuredPull,
): Promise<PullStats | undefined> {
  // The head is not one of this repository's commits, so the diff cannot be read here
  // (the `/files` route refuses for the same reason).
  if (pull.headRepo !== undefined && pull.headRepo !== key) return undefined;
  // A caller wired with the reduced client the proposal tests use has no diff calls at
  // all; asking would throw for a reason that says nothing about the pull.
  if (typeof enroute.findMergeBases !== "function" || typeof enroute.diffCommit !== "function") {
    return undefined;
  }

  try {
    const bases = await enroute.findMergeBases(key, pull.headSha, pull.baseSha);
    const base = bases.baseCommitIds[0] ?? pull.baseSha;
    const diff = await enroute.diffCommit(key, pull.headSha, base);
    const rendered = await renderChanges({ enroute }, key, diff.changes);
    // Counted after the diff so a diff that cannot be read still answers "unmeasured"
    // with one warning rather than two. A failed walk only costs the count, never the
    // sizes: the two are separate facts, and one being unavailable is not the other's.
    let commits: number | undefined;
    try {
      commits = await countCommitsAhead(enroute, key, pull.headSha, base);
    } catch (error) {
      log.warn("could not count a pull request's commits", {
        repo: key,
        pull: pull.number,
        error: error instanceof Error ? error.message : String(error),
      });
    }
    return {
      headSha: pull.headSha,
      baseSha: pull.baseSha,
      additions: rendered.stats.reduce((total, stat) => total + stat.additions, 0),
      deletions: rendered.stats.reduce((total, stat) => total + stat.deletions, 0),
      changedFiles: diff.changes.length,
      ...(commits !== undefined ? { commits } : {}),
    };
  } catch (error) {
    log.warn("could not compute a pull request's size", {
      repo: key,
      pull: pull.number,
      error: error instanceof Error ? error.message : String(error),
    });
    return undefined;
  }
}

export function hasCurrentStats(pull: PullRecord): pull is PullRecord & { stats: PullStats } {
  return (
    pull.stats !== undefined &&
    pull.stats.headSha === pull.headSha &&
    pull.stats.baseSha === pull.baseSha
  );
}

/**
 * Whether the record's size carries a commit count for these tips.
 *
 * Separate from `hasCurrentStats` because the two measurements can arrive separately: a
 * record written before commit counts existed has correct sizes and no count, and a list
 * must keep answering the sizes while `commits` stays `null`.
 */
export function hasCurrentCommitCount(
  pull: PullRecord,
): pull is PullRecord & { stats: PullStats & { commits: number } } {
  return hasCurrentStats(pull) && pull.stats.commits !== undefined;
}

/**
 * Write the totals onto the record without touching `updatedAt`: a measurement must not
 * move the pull request up the "recently updated" sort.
 */
export async function storePullStats(
  repo: RepoStore,
  number: number,
  stats: PullStats,
): Promise<boolean> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const current = await repo.pulls.get(String(number));
    // The head moved while the diff was in flight; the measurement describes a version
    // that no longer exists, so the next writer measures the new one.
    if (!current || current.headSha !== stats.headSha || current.baseSha !== stats.baseSha) {
      return false;
    }
    // A later measurement of the same tips may have failed to count where an earlier one
    // succeeded, or vice versa. Keep the count that exists rather than trading a fact for
    // an absence; both describe the same head/base pair, so neither is stale.
    const next: PullStats =
      stats.commits === undefined && current.stats?.commits !== undefined
        ? { ...stats, commits: current.stats.commits }
        : stats;
    if (hasCurrentStats(current) && current.stats.commits === next.commits) return true;
    try {
      await repo.pulls.put(
        { ...current, stats: next, version: current.version + 1 },
        current.version,
      );
      return true;
    } catch (error) {
      if (!(error instanceof ConflictError)) throw error;
    }
  }
  return false;
}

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
    has_projects: false,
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

export function sendJson(c: ApiContext, value: unknown, status = 200): Response {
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
  // No credential was presented, so this is the ceiling a token could carry rather than
  // a claim about this caller. `gh auth login` reads it to check `repo` and `read:org`;
  // an authenticated response reports the token's own list (0069).
  c.header("X-OAuth-Scopes", TOKEN_SCOPES.join(", "));
  // The scope this operation accepts, so a client can say which one is missing instead of
  // repeating the bare status. The header middleware never runs on this path — it returns
  // before `next()` — so the 401 would otherwise be the one answer with no hint.
  c.header("X-Accepted-OAuth-Scopes", acceptedScopes(c.req.method, c.req.path));
  return apiError(c, 401, "Requires authentication");
}

/**
 * A personal access token that is valid but too narrow for the operation (0069).
 *
 * This is deliberately distinct from the route's own `forbidden`: that one means the
 * account may not, this one means the credential may not while the account might. The
 * two headers tell `gh` which, and the body is GitHub's wording for a scope refusal.
 */
export function scopeDenied(c: ApiContext, required: string, scopes: readonly string[]): Response {
  c.header("X-OAuth-Scopes", scopes.join(", "));
  c.header("X-Accepted-OAuth-Scopes", required);
  return apiError(c, 403, "Resource not accessible by personal access token");
}

export function forbidden(c: ApiContext, message = "Forbidden", permission?: string): Response {
  return apiError(c, 403, message, permission === undefined ? {} : { permission });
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
  const recorded = (await deps.store.repositories.get(key))?.defaultBranch;
  const fallback = (recorded ?? defaultBranch).replace(/^refs\/heads\//, "");
  const wanted = ref && ref !== "" ? ref : fallback;

  const found = refs.find(
    (candidate) =>
      candidate.name === `refs/heads/${wanted}` || candidate.name === `refs/tags/${wanted}`,
  );
  if (found) return { name: wanted, sha: found.objectId };

  if (/^[0-9a-f]{40}$|^[0-9a-f]{64}$/.test(wanted)) {
    return { name: wanted, sha: wanted };
  }

  return undefined;
}

export async function readCommit(deps: ApiDeps, key: string, sha: string) {
  const result = await deps.enroute.listCommits(key, sha, { limit: 1 });
  return result.commits[0];
}

export async function readTree(deps: ApiDeps, key: string, sha: string) {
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

export function identityJson(identity: { name: string; email: string; timestamp?: number }): {
  name: string;
  email: string;
  date: string;
} {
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
