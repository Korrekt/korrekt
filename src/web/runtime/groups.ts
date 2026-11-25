import type { Stage8 } from "./chain";
import { isGroupAdmin as isGroupAdminAccess } from "../../api/v3/teams";
import { ANONYMOUS_CLAIMS } from "../../auth/authenticate";
import { accessFromClaims, isAdmin as isAdminAccess } from "../../policy/access";
import type { Access } from "../../policy/access";
import type { OrgJson, WebContext } from "./types";

export function groupsRuntime(rt: Stage8) {
  const { deps, apiJson, sessionClaims } = rt;
  /** Groups are rendered with their avatar version so a new image is not a stale one. */
  const withAvatar = async <T extends { login: string }>(
    group: T,
  ): Promise<T & { avatar?: string }> => {
    const avatar = await deps.deps.store.avatars.get(group.login.toLowerCase());
    return avatar ? { ...group, avatar: avatar.hash } : group;
  };

  // Access is resolved once per page from the session claims and the store, because a
  // Korrekt-managed group's roster can change while a session is still valid (D36).
  const accessOf = async (claims: { login: string; groups: string[] }): Promise<Access> =>
    accessFromClaims(deps.deps.store, claims);

  const isAdminClaims = (access: Access) => isAdminAccess(access);
  const isGroupAdminClaims = (access: Access, group: string) => isGroupAdminAccess(access, group);

  const groupClaims = async (c: WebContext) => (await sessionClaims(c)) ?? ANONYMOUS_CLAIMS;

  const loadGroup = async (c: WebContext, group: string) => {
    const org = await apiJson<OrgJson>(c, `/orgs/${group}`);
    return org ? await withAvatar(org) : org;
  };

  return { withAvatar, accessOf, isAdminClaims, isGroupAdminClaims, groupClaims, loadGroup };
}

export type GroupsRuntime = ReturnType<typeof groupsRuntime>;
