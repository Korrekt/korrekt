import { type GroupRecord, type TeamRecord, visibilityOf } from "../../../store/types";
import { isGroupAdmin, type Access } from "../../../policy/access";
import { apiUrl, iso, type ApiContext, type ApiDeps } from "../helpers";

/**
 * Groups and teams (D32).
 *
 * A group is one top-level namespace — no sub-groups, so a key is a single path segment
 * by construction. Who may administer a group still comes from claims (D5); teams exist
 * because review routing needs a named set of people, and that set is not something the
 * IdP has to know about.
 */

export const KEY = /^[a-z0-9][a-z0-9._-]{0,62}$/;
export const SLUG = /^[a-z0-9][a-z0-9-]{0,62}$/;
export const LOGIN = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/;

export { isGroupAdmin } from "../../../policy/access";

/** A member is a reader: they may see the group, administer nothing. */
export function isGroupMember(access: Access, group: string): boolean {
  return isGroupAdmin(access, group) || access.reads.has(group);
}

/** A group with no public repository is private, exactly like the repositories in it. */
export async function groupIsPublic(deps: ApiDeps, group: string): Promise<boolean> {
  for (const meta of await deps.store.repositories.list()) {
    if (meta.key.split("/")[0] === group && visibilityOf(meta) === "public") return true;
  }
  return false;
}

export function teamJson(deps: ApiDeps, team: TeamRecord): Record<string, unknown> {
  const base = apiUrl(deps, `/orgs/${team.group}/teams/${team.slug}`);
  return {
    id: 0,
    node_id: `${team.group}/${team.slug}`,
    name: team.name,
    slug: team.slug,
    description: team.description,
    url: base,
    html_url: `${deps.publicUrl}/groups/${team.group}/teams/${team.slug}`,
    members_url: `${base}/members{/member}`,
    repositories_url: `${base}/repos`,
    permission: team.maintainers.length > 0 ? "push" : "pull",
    members_count: team.members.length,
    maintainers_count: team.maintainers.length,
    // Korrekt extension: the arrays GitHub returns through separate endpoints.
    members: team.members,
    maintainers: team.maintainers,
    repositories: team.repositories ?? [],
    group: team.group,
  };
}

export function groupJson(
  deps: ApiDeps,
  group: string,
  record: GroupRecord | undefined,
): Record<string, unknown> {
  const base = apiUrl(deps, `/orgs/${group}`);
  return {
    login: group,
    id: 0,
    node_id: `group:${group}`,
    url: base,
    repos_url: `${base}/repos`,
    events_url: `${base}/events`,
    hooks_url: `${base}/hooks`,
    issues_url: `${base}/issues`,
    members_url: `${base}/members{/member}`,
    public_members_url: `${base}/public_members{/member}`,
    avatar_url: `${deps.publicUrl}/avatars/${group}`,
    description: record?.description ?? "",
    name: record?.name ?? group,
    company: null,
    blog: "",
    location: null,
    email: null,
    twitter_username: null,
    is_verified: false,
    has_organization_projects: false,
    has_repository_projects: false,
    public_repos: 0,
    public_gists: 0,
    followers: 0,
    following: 0,
    html_url: `${deps.publicUrl}/groups/${group}`,
    created_at: iso(record?.createdAt ?? deps.now()),
    updated_at: iso(record?.createdAt ?? deps.now()),
    type: "Organization",
    // Korrekt extension: the stored record, when there is one.
    ...(record ? { display_name: record.name, has_record: true } : { has_record: false }),
  };
}

export function readBody(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : undefined;
}

export function text(value: unknown, max: number): string | undefined {
  return typeof value === "string" ? value.trim().slice(0, max) : undefined;
}

export async function visibleGroup(deps: ApiDeps, access: Access, group: string): Promise<boolean> {
  return isGroupMember(access, group) || (await groupIsPublic(deps, group));
}

export async function findTeam(deps: ApiDeps, c: ApiContext, group: string) {
  const slug = c.req.param("slug") ?? "";
  return deps.store.teams.get(`${group}/${slug}`);
}
