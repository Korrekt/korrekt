/** The repository record Korrekt keeps; Enroute owns the refs and objects (D6). */

import type { Actor, Versioned } from "./core";
import type { MirrorRecord } from "./mirror";
import type { Visibility } from "./visibility";

export interface RepositoryMeta extends Versioned {
  key: string;
  description: string;
  /** A project fact, like the description: `gh repo edit --homepage`. */
  homepage?: string;
  /** Lowercase, hyphenated, at most twenty — GitHub's own limits. */
  topics?: string[];
  /**
   * Who may read the repository (0073). Absent on records written before the ladder
   * existed; `visibilityOf` reads `private` for those, so an upgrade changes no one's
   * access. New writes set this and leave `private` to the compatibility answer.
   */
  visibility?: Visibility;
  /** The pre-0073 field: true meant the owning group could read it. Kept so an old
   * record still answers; `visibilityOf` is the only reader that should consult it. */
  private: boolean;
  archived: boolean;
  defaultBranch: string;
  createdAt: number;
  updatedAt: number;
  createdBy: Actor;
  /** Pull mirror configuration (D44). It rides on the repository record, so there is one place a mirror can be. */
  mirror?: MirrorRecord;
  /**
   * Whether someone with read but no write may open a proposal branch (0051).
   *
   * Absent means on: 0052 settles the default for a repository that has never been asked,
   * and it is the same answer `acceptsContributions` gives for a repository Korrekt has no
   * record of at all. Only an explicit `false` closes the door.
   */
  acceptOutsideContributions?: boolean;
}
