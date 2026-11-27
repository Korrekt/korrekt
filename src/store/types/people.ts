/** Accounts, sessions, signing keys, blocks, follows and notifications. */

import type { Versioned } from "./core";

/** An uploaded avatar (D37-adjacent profile depth): a file on disk plus a content hash. */
export interface AvatarRecord extends Versioned {
  login: string;
  /** File name under `avatarDir()`. */
  file: string;
  contentType: string;
  /** Cache busting: the URL carries this, so a new avatar is a new URL. */
  hash: string;
  updatedAt: number;
}

/**
 * One signed-in browser. `id` is the session token's `jti`, which is what the revocation
 * bucket already understands — signing out everywhere is the same mechanism as revoking a
 * token (D24).
 */
export interface SessionRecord extends Versioned {
  login: string;
  createdAt: number;
  lastSeenAt: number;
  userAgent?: string;
  ip?: string;
  endedAt?: number;
}

/** A follow edge. `id` is `<follower>-><followee>`, so a follow is idempotent. */
/**
 * An OpenPGP public key a person registered (0086).
 *
 * The row holds the armor as it was uploaded, not the parsed key: parsing is what a
 * verification does, and a key that stops parsing (a parser fix, a new algorithm) should be
 * re-read rather than rejected forever. `id` names the login and the fingerprint, so the
 * same key cannot be registered twice.
 */
export interface GpgKeyRecord extends Versioned {
  login: string;
  /** The v4 fingerprint, uppercase hex. */
  fingerprint: string;
  /** The GnuPG-style short id: the fingerprint's last sixteen digits. */
  keyId: string;
  armored: string;
  /** The user ids on the key, for the page that lists it. */
  emails: string[];
  createdAt: number;
}

/** An SSH key a person registered for signing (`git -c gpg.format=ssh`), which is 0086. */
export interface SshSigningKeyRecord extends Versioned {
  login: string;
  /** The key line's base64 blob, which is what an SSH signature names. */
  fingerprint: string;
  /** `ssh-ed25519 AAAA... comment` as it was uploaded. */
  key: string;
  /** What the person called it; GitHub asks for one and so does the page. */
  title: string;
  createdAt: number;
}

/**
 * One person hiding another (0087).
 *
 * The edge is `<blocker>:<blocked>`: blocking twice is the same row, and an unblock is a
 * delete of that row. It is not moderation — nothing here is visible to anyone else, and no
 * content is removed. What it does is refuse a follow in either direction and take the
 * blocked person's activity out of the blocker's dashboards and feeds.
 */
export interface BlockRecord extends Versioned {
  blocker: string;
  blocked: string;
  createdAt: number;
}

export interface FollowRecord extends Versioned {
  follower: string;
  followee: string;
  createdAt: number;
}

/**
 * What a person chose to say about themselves. The identity itself is the IdP's; this is
 * presentation only (D5) and never reaches an authorization decision.
 */
/**
 * What a person wants to be emailed about (D37). Email is off by default: a forge that
 * starts mailing people the moment it is installed is a forge people turn off.
 */
export interface NotificationPrefs {
  /** Master switch. Without it nothing is emailed, whatever the per-event flags say. */
  email: boolean;
  /** Per-reason opt-in; `reason` is the value in the notification record. */
  events?: Record<string, boolean>;
}

/** One address on a person's account; the primary verified one receives notifications. */
export interface EmailAddress {
  address: string;
  primary: boolean;
  verified: boolean;
  visibility: "public" | "private";
  /** Set while verification is pending; cleared when it succeeds. */
  token?: string;
  addedAt: number;
}

/** The places `/` may land (0106): five, and each one is a page that exists. */
export type HomeDestination = "home" | "repositories" | "issues" | "pulls" | "groups";

export const HOME_DESTINATIONS: HomeDestination[] = [
  "home",
  "repositories",
  "issues",
  "pulls",
  "groups",
];

export interface UserRecord extends Versioned {
  login: string;
  /** Set at first sign-in from the IdP; the address notifications will go to. */
  email?: string;
  /** Additional addresses, each verified separately (D3's profile depth). */
  emails?: EmailAddress[];
  notificationPrefs?: NotificationPrefs;
  /**
   * Where `/` lands for this person (0106). Absent means the home radar, which is what an
   * account that has never chosen gets — the same "absent is the old behaviour" rule the
   * visibility ladder follows.
   */
  homeDestination?: HomeDestination;
  displayName?: string;
  bio?: string;
  location?: string;
  website?: string;
  pronouns?: string;
  updatedAt: number;
}

/**
 * One person's emoji on one subject (0081).
 *
 * A subject is an issue/pull (by number) or a comment (by id); the id is
 * `<kind>:<subject>:<login>:<content>`, so a second click is the same row and one person
 * may hold several different reactions on one subject, as GitHub allows.
 */
export type ReactionContent =
  "+1" | "-1" | "laugh" | "hooray" | "confused" | "heart" | "rocket" | "eyes";

export const REACTION_CONTENTS: ReactionContent[] = [
  "+1",
  "-1",
  "laugh",
  "hooray",
  "confused",
  "heart",
  "rocket",
  "eyes",
];

export interface StarRecord extends Versioned {
  login: string;
  createdAt: number;
}

export interface WatchRecord extends Versioned {
  login: string;
  createdAt: number;
}

export type NotificationReason =
  "assign" | "author" | "comment" | "review_requested" | "mention" | "state_change" | "merge";

export interface NotificationRecord extends Versioned {
  login: string;
  repo: string;
  subjectType: "issue" | "pull" | "release" | "repository";
  subjectNumber?: number;
  reason: NotificationReason;
  title: string;
  url: string;
  unread: boolean;
  /** When it was last read. Separate from `updatedAt`, which is when the event happened:
      marking a thread read must not move it up a "newest first" list. */
  lastReadAt?: number;
  updatedAt: number;
}
