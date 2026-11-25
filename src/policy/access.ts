/**
 * Who may do what, in one place (D36).
 *
 * Before this module the answer was `claims.groups.includes(...)` at a dozen call sites,
 * which meant membership lived in the identity provider by construction: a deployment
 * without one could not manage a group, and removing someone from an IdP group only took
 * effect when their token was reissued.
 *
 * A group record now says where its membership comes from:
 *
 * - `idp` — claims are the permission (D5, unchanged). `korrekt:<group>:read|write`.
 * - `korrekt` — the stored roster is the permission. Claims are ignored for that group,
 *   which is the whole point of the switch: it lets a group opt out of whatever the IdP
 *   happens to send, including nothing at all.
 *
 * A namespace that claims name but the store has never seen stays claim-based, so an
 * existing deployment behaves exactly as it did before it ever logged into this version.
 *
 * Resolution reads the store, so a removed member loses access on their next request
 * rather than when their session expires.
 */

import type { TokenClaims } from "../enroute/hooks/token";
import { type GroupRecord, type Store, type Visibility, visibilityOf } from "../store/types";

export interface Access {
  login: string;
  /** Instance administrator: `korrekt:admin`. Always wins. */
  admin: boolean;
  /** Groups this person may write to. */
  writes: Set<string>;
  /** Groups this person administers. Always a subset of `writes`. */
  adminGroups: Set<string>;
  /** Groups this person may read. */
  reads: Set<string>;
  /** Individual repositories granted to a team this person belongs to. */
  repoWrites: Set<string>;
  /** Repositories a team granted `admin` on. Always a subset of `repoWrites`. */
  repoAdmins: Set<string>;
  repoReads: Set<string>;
}

const CLAIM = /^korrekt:([a-z0-9][a-z0-9._-]*):(read|write|admin)$/;

export const NO_ACCESS: Access = {
  login: "",
  admin: false,
  writes: new Set(),
  adminGroups: new Set(),
  reads: new Set(),
  repoWrites: new Set(),
  repoAdmins: new Set(),
  repoReads: new Set(),
};

export type GroupSource = "idp" | "korrekt";

/**
 * Where a group's membership comes from. Records written before the switch existed carry
 * no field and stay IdP-managed, so upgrading changes nobody's access.
 */
export function membershipSource(record: GroupRecord | undefined): GroupSource {
  return record?.membershipSource === "korrekt" ? "korrekt" : "idp";
}

export async function accessFromClaims(
  store: Store | undefined,
  claims: Pick<TokenClaims, "login" | "groups"> | null | undefined,
): Promise<Access> {
  if (!claims?.login) return NO_ACCESS;

  const login = claims.login;
  const admin = claims.groups.includes("korrekt:admin");
  const writes = new Set<string>();
  const adminGroups = new Set<string>();
  const reads = new Set<string>();
  const repoWrites = new Set<string>();
  const repoAdmins = new Set<string>();
  const repoReads = new Set<string>();

  for (const claim of claims.groups) {
    const match = CLAIM.exec(claim);
    if (!match) continue;
    const group = match[1] as string;
    if (match[2] === "write" || match[2] === "admin") writes.add(group);
    else reads.add(group);
    if (match[2] === "admin") adminGroups.add(group);
  }

  // A stored roster replaces the claims for that group, and only for that group.
  const groups = store ? await store.groups.list() : [];
  for (const record of groups) {
    if (membershipSource(record) !== "korrekt") continue;
    const group = record.key;
    const member = record.members?.includes(login) ?? false;
    const groupAdmin = record.admins?.includes(login) ?? false;
    // The switch means what it says: for this group the IdP is not consulted, not even
    // to keep someone in. Whoever flips it is added to `admins` in the same write, so
    // nobody locks themselves out, and an instance admin always keeps access.
    writes.delete(group);
    reads.delete(group);
    adminGroups.delete(group);
    if (groupAdmin) {
      writes.add(group);
      adminGroups.add(group);
    } else if (member) reads.add(group);
  }

  // Team grants are additive and per repository: they widen what a member of a team can
  // reach, and nothing here can take access away, so a grant cannot lock anyone out.
  const teams = store ? await store.teams.list() : [];
  for (const team of teams) {
    const member = team.members.includes(login) || team.maintainers.includes(login);
    if (!member) continue;
    for (const grant of team.repositories ?? []) {
      if (grant.permission === "write" || grant.permission === "admin") repoWrites.add(grant.repo);
      else repoReads.add(grant.repo);
      // Additive, like the write set: a second team's narrower grant must not take away
      // administration the first team granted.
      if (grant.permission === "admin") repoAdmins.add(grant.repo);
    }
  }

  // A collaborator grant is one person on one repository (0077). Additive like a team
  // grant, and compared by login before anything is added, so it cannot widen anyone else.
  const collaboratorGrants = store ? await store.collaborators.list() : [];
  for (const grant of collaboratorGrants) {
    if (grant.login !== login) continue;
    if (grant.permission === "write" || grant.permission === "admin") repoWrites.add(grant.repo);
    else repoReads.add(grant.repo);
    if (grant.permission === "admin") repoAdmins.add(grant.repo);
  }

  // A person owns their own namespace (0075): `POST /user/repos` names the login as the
  // owner, and until this existed a repository created that way matched no group, so its
  // creator could not read it. A group that holds the same key wins — that is the group's
  // namespace, and a login that happens to share a name is not its member.
  const ownNamespace = !groups.some((record) => record.key === login);
  if (ownNamespace) {
    writes.add(login);
    reads.add(login);
    adminGroups.add(login);
  }

  // Write implies read.
  for (const group of writes) reads.add(group);
  for (const repo of repoWrites) repoReads.add(repo);

  return { login, admin, writes, adminGroups, reads, repoWrites, repoAdmins, repoReads };
}

export function isAdmin(access: Access): boolean {
  return access.admin;
}

export function canWrite(access: Access, repoKey: string): boolean {
  if (access.admin) return true;
  return access.writes.has(ownerOf(repoKey)) || access.repoWrites.has(repoKey);
}

/**
 * Whether this person administers the repository, for the `permissions` object in the
 * repository payload (0005). Distinct from `admin`, which is the instance administrator.
 * A team grant is additive: any team that granted `admin` answers yes.
 */
export function canAdminister(access: Access, repoKey: string): boolean {
  if (access.admin) return true;
  return access.adminGroups.has(ownerOf(repoKey)) || access.repoAdmins.has(repoKey);
}

/**
 * Whether this person may read the repository (0073's ladder).
 *
 * Public is the world, internal is anyone signed in (a deployment's own people),
 * organisation is the owning group's readers and writers, and private is narrower still:
 * writing the group or being granted this repository, but not merely reading the group.
 */
export function canRead(
  access: Access,
  repoKey: string,
  meta: { visibility?: Visibility; private?: boolean },
): boolean {
  if (canWrite(access, repoKey)) return true;
  switch (visibilityOf(meta)) {
    case "public":
      return true;
    case "internal":
      // NO_ACCESS has no login; an anonymous request is the only reader this excludes.
      return access.login !== "";
    case "organisation":
      return access.reads.has(ownerOf(repoKey)) || access.repoReads.has(repoKey);
    case "private":
      return access.repoReads.has(repoKey);
  }
}

export function isGroupAdmin(access: Access, group: string): boolean {
  if (access.admin) return true;
  return access.writes.has(group.toLowerCase());
}

/**
 * A pull request whose head lives in another repository: read on the base, write on the
 * repository that owns the branch.
 *
 * Opening a pull request against someone else's repository is not a write to that
 * repository — the merge is, and that is checked where the merge happens. What the caller
 * must own is the branch being proposed, or a proposal would be a claim about somebody
 * else's commits.
 */
export function canProposeHead(
  access: Access,
  baseKey: string,
  baseMeta: { visibility?: Visibility; private?: boolean },
  headKey: string,
): boolean {
  if (!canRead(access, baseKey, baseMeta)) return false;
  if (headKey === baseKey) return canWrite(access, baseKey);
  return canWrite(access, headKey);
}

/** Can this person see the group at all: administer it, read it, or own a repo in it. */
export async function visibleGroup(store: Store, access: Access, group: string): Promise<boolean> {
  if (isGroupAdmin(access, group) || access.reads.has(group)) return true;
  const repositories = await store.repositories.list();
  return repositories.some(
    (record) => ownerOf(record.key) === group && canRead(access, record.key, record),
  );
}

export function ownerOf(repoKey: string): string {
  return repoKey.split("/")[0] ?? "";
}

/** Groups this person administers, for a settings list that does not scan the store twice. */
export function administeredGroups(access: Access): string[] {
  return [...access.writes].sort();
}
