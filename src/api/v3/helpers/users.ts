import type { TokenClaims } from "../../../enroute/hooks/token";
import type { FollowRecord, LabelRecord, RepoStore } from "../../../store/types";

import { type ApiDeps } from "./deps";
import { apiUrl, avatarUrl, htmlUrl, iso, nodeId, numericId } from "./format";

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
