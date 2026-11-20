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
import type { GroupRecord, Store } from "../store/types";

export interface Access {
  login: string;
  /** Instance administrator: `korrekt:admin`. Always wins. */
  admin: boolean;
  /** Groups this person may write to. */
  writes: Set<string>;
  /** Groups this person may read. */
  reads: Set<string>;
  /** Individual repositories granted to a team this person belongs to. */
  repoWrites: Set<string>;
  repoReads: Set<string>;
}

const CLAIM = /^korrekt:([a-z0-9][a-z0-9._-]*):(read|write)$/;

export const NO_ACCESS: Access = {
  login: "",
  admin: false,
  writes: new Set(),
  reads: new Set(),
  repoWrites: new Set(),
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

export function accessFromClaims(
  store: Store | undefined,
  claims: Pick<TokenClaims, "login" | "groups"> | null | undefined,
): Access {
  if (!claims?.login) return NO_ACCESS;

  const login = claims.login;
  const admin = claims.groups.includes("korrekt:admin");
  const writes = new Set<string>();
  const reads = new Set<string>();
  const repoWrites = new Set<string>();
  const repoReads = new Set<string>();

  for (const claim of claims.groups) {
    const match = CLAIM.exec(claim);
    if (!match) continue;
    const group = match[1] as string;
    if (match[2] === "write") writes.add(group);
    else reads.add(group);
  }

  // A stored roster replaces the claims for that group, and only for that group.
  for (const record of store?.groups.list() ?? []) {
    if (membershipSource(record) !== "korrekt") continue;
    const group = record.key;
    const member = record.members?.includes(login) ?? false;
    const groupAdmin = record.admins?.includes(login) ?? false;
    // The switch means what it says: for this group the IdP is not consulted, not even
    // to keep someone in. Whoever flips it is added to `admins` in the same write, so
    // nobody locks themselves out, and an instance admin always keeps access.
    writes.delete(group);
    reads.delete(group);
    if (groupAdmin) writes.add(group);
    else if (member) reads.add(group);
  }

  // Team grants are additive and per repository: they widen what a member of a team can
  // reach, and nothing here can take access away, so a grant cannot lock anyone out.
  for (const team of store?.teams.list() ?? []) {
    const member = team.members.includes(login) || team.maintainers.includes(login);
    if (!member) continue;
    for (const grant of team.repositories ?? []) {
      if (grant.permission === "write" || grant.permission === "admin") repoWrites.add(grant.repo);
      else repoReads.add(grant.repo);
    }
  }

  // Write implies read.
  for (const group of writes) reads.add(group);
  for (const repo of repoWrites) repoReads.add(repo);

  return { login, admin, writes, reads, repoWrites, repoReads };
}

export function isAdmin(access: Access): boolean {
  return access.admin;
}

export function canWrite(access: Access, repoKey: string): boolean {
  if (access.admin) return true;
  return access.writes.has(ownerOf(repoKey)) || access.repoWrites.has(repoKey);
}

export function canRead(
  access: Access,
  repoKey: string,
  meta: { private: boolean },
): boolean {
  if (canWrite(access, repoKey)) return true;
  if (!meta.private) return true;
  return access.reads.has(ownerOf(repoKey)) || access.repoReads.has(repoKey);
}

export function isGroupAdmin(access: Access, group: string): boolean {
  if (access.admin) return true;
  return access.writes.has(group.toLowerCase());
}

/**
 * Forking is read-then-write, and it is the only thing it is (D3, D25).
 *
 * The caller needs to read the parent and to write the namespace the fork will live in —
 * usually their own login's claim. Nothing is copied from the parent's access: a fork does
 * not give the caller anything on the parent, and the parent's owner gets nothing on the
 * fork, because there is no claim that says so and inventing a rule here would be a second
 * authority on who may write what.
 */
export function canFork(
  access: Access,
  parentKey: string,
  parentMeta: { private: boolean },
  forkKey: string,
): boolean {
  return canRead(access, parentKey, parentMeta) && canWrite(access, forkKey);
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
  baseMeta: { private: boolean },
  headKey: string,
): boolean {
  if (!canRead(access, baseKey, baseMeta)) return false;
  if (headKey === baseKey) return canWrite(access, baseKey);
  return canWrite(access, headKey);
}

/** Can this person see the group at all: administer it, read it, or own a repo in it. */
export function visibleGroup(store: Store, access: Access, group: string): boolean {
  if (isGroupAdmin(access, group) || access.reads.has(group)) return true;
  return store.repositories
    .list()
    .some(
      (record) =>
        ownerOf(record.key) === group && (!record.private || canRead(access, record.key, record)),
    );
}

export function ownerOf(repoKey: string): string {
  return repoKey.split("/")[0] ?? "";
}

/** Groups this person administers, for a settings list that does not scan the store twice. */
export function administeredGroups(access: Access): string[] {
  return [...access.writes].sort();
}
