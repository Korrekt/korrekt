/** Groups (organisations), teams and per-repository collaborator grants (D32, 0077). */

import type { Actor, Versioned } from "./core";

/**
 * A group is one top-level namespace: a GitHub organisation, never a sub-group (D32).
 * The record is presentation; membership and permission still come from claims (D5).
 */
export interface GroupRecord extends Versioned {
  key: string;
  name: string;
  description: string;
  /**
   * Where membership comes from (D36). Absent means `idp`: a record written before the
   * switch existed keeps claim-based access, so upgrading changes nobody's permissions.
   */
  membershipSource?: "idp" | "korrekt";
  /** Only meaningful when `membershipSource` is `korrekt`; readers of the group. */
  members?: string[];
  /** Only meaningful when `membershipSource` is `korrekt`; may administer the group. */
  admins?: string[];
  createdAt: number;
  createdBy: Actor;
}

/**
 * A team is a named set of people inside exactly one group. Team membership routes
 * reviews; it never grants repository access on its own (D32).
 */
export type TeamPermission = "read" | "write" | "admin";

/**
 * A repository a team may use. Team membership is managed in Korrekt (unlike a group's,
 * which may defer to the IdP), so this is a grant this deployment fully controls.
 */
export interface TeamGrant {
  /** `owner/name`. */
  repo: string;
  permission: TeamPermission;
}

/**
 * One person's grant on one repository (0077).
 *
 * A team grant reaches everyone in the team; this is the narrow form, and it exists
 * because a source forge has collaborators and its users expect them to arrive with the
 * import. Additive like a team grant: it can widen access and never take it away.
 */
export interface CollaboratorRecord extends Versioned {
  /** `<repo>:<login>`: the id and the uniqueness in one string. */
  id: string;
  repo: string;
  login: string;
  permission: TeamPermission;
  createdAt: number;
  updatedAt: number;
}

export interface TeamRecord extends Versioned {
  /** `group/slug`; the id and the address in one string. */
  group: string;
  slug: string;
  name: string;
  description: string;
  members: string[];
  maintainers: string[];
  /** Absent on records written before team grants existed: no access, same as empty. */
  repositories?: TeamGrant[];
  createdAt: number;
  updatedAt: number;
}
