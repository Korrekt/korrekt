/**
 * Review state and the small amount of metadata Korrekt owns (D7).
 *
 * Enroute owns repositories, refs and objects (D6). These records are the
 * things it deliberately does not: issues, pull requests, comments, reviews,
 * labels, protection rules and the operational records around them.
 */

import type { ObjectStore } from "./objects";

export interface Actor {
  /** Stable IdP subject. Never an email, never a token. */
  sub: string;
  login: string;
  name?: string;
  email?: string;
}

export interface Versioned {
  id: string;
  version: number;
}

/**
 * How to authenticate to a mirror's upstream (D44).
 *
 * Kept on the record because Enroute stores no remote: every fetch carries the credentials
 * again. Nothing in this shape may reach an API response — `has_credentials` is the only
 * signal a client gets.
 */
export type MirrorCredentials =
  { kind: "basic"; username: string; password: string } | { kind: "bearer"; token: string };

export interface MirrorRefChange {
  ref: string;
  change: "updated" | "deleted";
}

/**
 * One ref a push mirror sends (D44). The list is always explicit: which refs leave a
 * repository is a decision, and a default would make it silently.
 *
 * An empty `source` would mean "delete `destination` on the remote", which is refused:
 * pushing a mirror is about content, not about erasing somebody else's refs.
 */
export interface MirrorRefSpec {
  /** Fully qualified local ref, e.g. `refs/heads/main`. */
  source: string;
  /** Fully qualified ref on the remote; defaults to `source`. */
  destination?: string;
}

/** A ref Enroute refused during a fetch, with its own words (D44: one bad ref is not the whole mirror). */
export interface MirrorRefRejection {
  ref: string;
  message: string;
}

/** One fetch attempt, successful or not. `error` is set only when the call itself failed. */
export interface MirrorRunRecord {
  /** When the attempt started; this is what the interval is measured from. */
  startedAt: number;
  finishedAt: number;
  changes: MirrorRefChange[];
  rejected: MirrorRefRejection[];
  /**
   * Set when the lists below were clipped for the record's size. The fetch answers, and the
   * API's `outcome`, still carry every ref; the JSONL record is rewritten on every run and
   * must not grow with a repository's whole branch list.
   */
  truncated?: boolean;
  /**
   * Why the call failed: unreachable upstream, refused credentials, a refused pack. Recorded
   * rather than swallowed, because a mirror that cannot reach its upstream must look broken
   * and not merely old (D44).
   */
  error?: string;
}

/**
 * A mirror (D44). A pull mirror makes the upstream the source of truth for the prefixes
 * it names and makes clients read-only; a push mirror sends an explicit ref list to the
 * upstream and leaves this repository writable. Absent means the repository is ordinary.
 *
 * `direction` is optional so that records written before push mirrors existed keep the
 * only behaviour they could have had: pull.
 */
export interface MirrorRecord {
  /** Smart HTTP git URL, e.g. `https://github.com/acme/widgets.git`. */
  upstream: string;
  /** Absent means pull, which is what every pre-existing record is. */
  direction?: "pull" | "push";
  /** Pull: ref name prefixes to mirror, each starting with `refs/`. Empty for a push mirror. */
  prefixes: string[];
  /** Push: the explicit refs to send. Never empty for a push mirror. */
  refs?: MirrorRefSpec[];
  /**
   * Push: send even when the remote holds commits this repository does not. Off unless an
   * operator set it explicitly, because it is the flag that discards remote history (D44).
   */
  force?: boolean;
  /** Seconds between attempts, measured from the last attempt's start. */
  intervalSeconds: number;
  /** Pull credentials. Still on the record because a fetch needs them per call (D44). */
  credentials?: MirrorCredentials;
  /**
   * Push credentials, encrypted with the deployment's secret key. A write credential to
   * somebody else's server is among the most sensitive values here, so unlike the pull
   * shape it is never stored in plaintext and never leaves in an API response.
   */
  credentialsCiphertext?: string;
  createdBy: Actor;
  createdAt: number;
  updatedAt: number;
  lastRun?: MirrorRunRecord;
  /** Consecutive failed attempts; reset by a success. Legible staleness, not a counter for its own sake. */
  consecutiveFailures?: number;
}

/**
 * Who may read a repository (0073): the world, any signed-in account on this instance,
 * the owning group, or only the people it was granted to.
 */
export type Visibility = "public" | "internal" | "organisation" | "private";

/** Narrowest last; the order is the ladder, not an alphabetical accident. */
export const VISIBILITIES: readonly Visibility[] = [
  "public",
  "internal",
  "organisation",
  "private",
];

export const VISIBILITY_LABELS: Record<Visibility, string> = {
  public: "Public",
  internal: "Internal",
  organisation: "Organisation",
  private: "Private",
};

export function isVisibility(value: unknown): value is Visibility {
  return typeof value === "string" && (VISIBILITIES as readonly string[]).includes(value);
}

/**
 * The one place a record's visibility is decided. Records written before 0073 carry only
 * `private`, where true meant "the owning group can read it" — which is `organisation`
 * now — so an upgrade changes nobody's access.
 */
export function visibilityOf(record: { visibility?: Visibility; private?: boolean }): Visibility {
  if (isVisibility(record.visibility)) return record.visibility;
  return record.private === false ? "public" : "organisation";
}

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

export interface IssueRecord extends Versioned {
  number: number;
  title: string;
  body: string;
  state: "open" | "closed";
  locked: boolean;
  author: Actor;
  assignees: string[];
  labels: string[];
  milestone?: number;
  commentCount: number;
  createdAt: number;
  updatedAt: number;
  closedAt?: number;
}

/**
 * One issue waiting on another (0082).
 *
 * A relation row rather than a list on either issue: the two directions are one fact, and
 * a list on one record would need a scan to answer the other. The id names both ends, so
 * adding the same dependency twice is the same row.
 */
export interface DependencyRecord extends Versioned {
  /** The issue that cannot proceed. */
  blockedNumber: number;
  /** The issue it waits for. */
  blockingNumber: number;
  createdBy: string;
  createdAt: number;
}

export interface CommentRecord extends Versioned {
  subjectType: "issue" | "pull";
  subjectNumber: number;
  author: Actor;
  body: string;
  createdAt: number;
  updatedAt: number;
}

/**
 * One reference a record's text made, as the console reads it back (0071).
 *
 * A reference is recorded when the text is written — an issue or pull body, or a comment —
 * so this is a row lookup and not a scan. `kind`, `title` and `state` are resolved only for
 * a reference inside the same repository: another repository's record was never read here,
 * and guessing at it would be worse than linking the number the author wrote.
 */
export interface IssueLink {
  /** Repository key the reference names. */
  scope: string;
  number: number;
  kind?: "issue" | "pull";
  title?: string;
  state?: string;
}

/**
 * Diff totals for one head/base pair, cached on the pull request.
 *
 * The head is the key as well as the value: a push moves `headSha`, and a record whose
 * `stats.headSha` no longer matches is treated as having none, exactly like a record
 * written before this field existed.
 */
export interface PullStats {
  headSha: string;
  baseSha: string;
  additions: number;
  deletions: number;
  changedFiles: number;
  /**
   * Commits the base lacks, counted during the same walk that measured the diff.
   *
   * Absent when the walk never reached the merge base inside the page bound: a pull with
   * more commits than were read has no honest total here, and `null` in JSON says "not
   * measured" where a capped number would claim to be the whole history. The walk is
   * capped for the same reason `/pulls/:n/commits` is.
   */
  commits?: number;
}

export interface PullRecord extends Versioned {
  number: number;
  /** Set through the issue lock route, which is where `gh pr lock` points (D24-adjacent). */
  locked?: boolean;
  title: string;
  body: string;
  state: "open" | "closed" | "merged";
  draft: boolean;
  author: Actor;
  headRef: string;
  headSha: string;
  /**
   * The repository the head branch lives in, when it is not this one. Absent means the head
   * is a branch of this repository.
   *
   * `headSha` alone cannot say where to fetch the commit, so the edge has to be stored: a
   * reader that assumed the record's own repository would look for a commit it does not have.
   */
  headRepo?: string;
  baseRef: string;
  baseSha: string;
  mergedBy?: Actor;
  mergedAt?: number;
  mergeCommit?: string;
  /**
   * GitHub gives a pull request the same label and assignee semantics as an issue, and the
   * `issues/:number` label routes serve both. Optional so a record written before these
   * fields existed still loads: the projection is append-only and has no migration (D7).
   */
  labels?: string[];
  assignees?: string[];
  /** Logins asked to review, shown until they review (D32 routing). */
  requestedReviewers?: string[];
  /** Team ids asked to review, e.g. `acme/security`. */
  requestedTeams?: string[];
  closedAt?: number;
  createdAt: number;
  updatedAt: number;
  /**
   * When the head branch last moved, for a branch that lives here (0053).
   *
   * `updatedAt` is also touched by a title edit, so it cannot answer "was this pushed in
   * the last ninety days". Absent on a pull request whose head is somebody else's branch:
   * its pushes land in another repository and are recorded there.
   */
  lastPushAt?: number;
  /**
   * The size of the diff at `headSha`/`baseSha`. Absent on records written before it
   * existed and deliberately not refreshed by the list endpoints: they answer from the
   * store, and a missing value is filled by the next single-pull read.
   */
  stats?: PullStats;
}

export type ReviewState = "approved" | "changes_requested" | "commented";

export interface ReviewRecord extends Versioned {
  pullNumber: number;
  author: Actor;
  state: ReviewState;
  body: string;
  /** The head the review saw. A later push makes it stale. */
  commitId: string;
  submittedAt: number;
  /**
   * Which requirement an approval satisfies (0030): `floor`, or `rule:<id>`.
   *
   * Absent on records written before capacities existed, and on reviews that are
   * not approvals. It is a Korrekt extension: the GitHub review shape ignores it.
   */
  capacity?: string;
  /**
   * Set when a maintainer dismissed this verdict (0076). The record is kept: the
   * conversation shows what was asked and what lifted it. A dismissed approval no
   * longer counts, and an earlier verdict does not come back.
   */
  dismissedAt?: number;
  dismissedBy?: Actor;
  dismissalMessage?: string;
}

export interface ReviewCommentRecord extends Versioned {
  pullNumber: number;
  reviewId?: string;
  author: Actor;
  path: string;
  line?: number;
  side?: "LEFT" | "RIGHT";
  body: string;
  inReplyTo?: string;
  createdAt: number;
}

export interface LabelRecord extends Versioned {
  name: string;
  color: string;
  description: string;
}

export interface MilestoneRecord extends Versioned {
  number: number;
  title: string;
  description: string;
  state: "open" | "closed";
  dueOn?: number;
  createdAt: number;
  updatedAt: number;
  creator?: Actor;
}

export interface TeamApprovalRuleRecord {
  /** Team ids of the form `group/slug`. */
  teams: string[];
  minApprovals: number;
}

export interface ProtectionRecord extends Versioned {
  /** An exact refname, or a prefix ending in `*`. */
  pattern: string;
  allowDirectPush: boolean;
  blockForce: boolean;
  blockDelete: boolean;
  requiredApprovals: number;
  dismissStale: boolean;
  requireUpToDate: boolean;
  /**
   * Additive review rules (D33). Every rule must be satisfied on top of
   * `requiredApprovals`; a rule naming a team that no longer exists blocks the merge.
   */
  approvalRules?: TeamApprovalRuleRecord[];
  /**
   * Check names that must end in `success` before a merge (D38). A name with no result at
   * all blocks: "nobody reported it" is not the same as "it passed".
   */
  requiredStatusChecks?: string[];
}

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

export type CheckStatus = "queued" | "in_progress" | "completed";
export type CheckConclusion =
  "success" | "failure" | "neutral" | "cancelled" | "timed_out" | "action_required" | "skipped";

/** One check run a runner reported for a commit (D38). */
export interface CheckRunRecord extends Versioned {
  name: string;
  headSha: string;
  status: CheckStatus;
  conclusion?: CheckConclusion;
  externalId?: string;
  detailsUrl?: string;
  startedAt?: number;
  completedAt?: number;
  output?: { title?: string; summary?: string };
  /** The runner token's subject, for "who reported this". */
  runner?: string;
}

export type RunStatus = "queued" | "running" | "success" | "failure" | "cancelled";

/** One pipeline run for a commit (D39). */
export interface RunRecord extends Versioned {
  repo: string;
  /** Short, human-quotable number, per repository. */
  number: number;
  sha: string;
  ref: string;
  event: "push" | "pull_request" | "workflow_dispatch";
  status: RunStatus;
  createdAt: number;
  startedAt?: number;
  completedAt?: number;
  createdBy: string;
  jobCount: number;
  /**
   * Both ends of the comparison a `pull_request` run tested. Recorded so a reviewer can see
   * what was built against what, and so `gh run view` need not guess the base from the run's
   * ref — the head branch alone says nothing about the target.
   */
  pull?: { number: number; baseRef: string; baseSha: string };
}

export type JobStatus = "queued" | "running" | "success" | "failure" | "cancelled";

/**
 * One job of a run, and the lease that makes a worker disposable (D41): a worker claims a
 * job for a while, renews it, and if it dies the reaper hands the job back.
 */
export interface JobRecord extends Versioned {
  repo: string;
  runId: string;
  runNumber: number;
  name: string;
  sha: string;
  ref: string;
  image: string;
  steps: Array<{ run: string; name?: string }>;
  env: Record<string, string>;
  needs: string[];
  timeoutSeconds: number;
  artifacts: string[];
  status: JobStatus;
  attempts: number;
  /** Set while a worker holds the job. */
  leaseExpiresAt?: number;
  /** The worker's chosen name, for display and logs. */
  runner?: string;
  /**
   * The account that holds the lease. Ownership is checked against this rather than
   * `runner`, because a worker names itself and could otherwise claim another's job.
   */
  leasedBy?: string;
  startedAt?: number;
  completedAt?: number;
  conclusion?: "success" | "failure" | "cancelled";
  exitCode?: number;
  error?: string;
  /**
   * The pre-chunk single log file, on the volume. Read only when `logChunks` is absent, so
   * a job that ran before logs were objects keeps its text.
   */
  logFile?: string;
  /** How many chunk objects this job's log has; absent means the legacy single file. */
  logChunks?: number;
  /** Bytes of log stored, so the cap is one addition rather than a listing. */
  logBytes?: number;
}

/** A zip a job produced (D39's artifacts key). */
export interface ArtifactRecord extends Versioned {
  repo: string;
  runId: string;
  runNumber: number;
  jobId: string;
  jobName: string;
  name: string;
  sizeBytes: number;
  /** File name inside the run's artifact directory. */
  file: string;
  createdAt: number;
  /** Set when the retention window passed; the bytes are gone, the record says why. */
  expiredAt?: number;
}

/** One commit status, the older and simpler sibling of a check run (D38). */
export interface StatusRecord extends Versioned {
  sha: string;
  state: "error" | "failure" | "pending" | "success";
  context: string;
  description?: string;
  targetUrl?: string;
  creator: string;
  createdAt: number;
}

/**
 * One OAuth device-flow login in progress: the short code a person types, and the
 * access token the client collects once they approve it. Short-lived by construction;
 * the record is the only state the flow needs.
 */
export interface DeviceCodeRecord extends Versioned {
  deviceCode: string;
  userCode: string;
  clientId: string;
  scope: string;
  status: "pending" | "approved" | "denied";
  token?: string;
  login?: string;
  expiresAt: number;
  interval: number;
  createdAt: number;
}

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

export interface UserRecord extends Versioned {
  login: string;
  /** Set at first sign-in from the IdP; the address notifications will go to. */
  email?: string;
  /** Additional addresses, each verified separately (D3's profile depth). */
  emails?: EmailAddress[];
  notificationPrefs?: NotificationPrefs;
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

/**
 * A project board: a name, and the columns in the order they are drawn (0085).
 *
 * Columns live inside the project because they have no meaning apart from it, and their
 * order is the order they are displayed in. A card is a separate record, because moving
 * one is one write.
 */
export interface ProjectColumn {
  id: string;
  name: string;
}

export interface ProjectRecord extends Versioned {
  /** Set for an organisation board (0088); a repository board leaves it out. */
  group?: string;
  name: string;
  body: string;
  state: "open" | "closed";
  columns: ProjectColumn[];
  createdBy: string;
  createdAt: number;
  updatedAt: number;
}

/**
 * One issue or pull on one board (0085).
 *
 * The id names the board and the subject, so an issue is on a board once and moving it is
 * an update rather than a second card. `position` orders cards inside a column.
 */
export interface ProjectCardRecord extends Versioned {
  projectId: string;
  columnId: string;
  subjectKind: "issue" | "pull";
  subjectNumber: number;
  /**
   * Which repository the subject lives in (0088). An organisation board spans repositories,
   * so a card has to say which one; a repository board leaves it out, because its board
   * already is the answer.
   */
  repository?: string;
  position: number;
  createdAt: number;
  updatedAt: number;
}

export interface ReactionRecord extends Versioned {
  subjectKind: "issue" | "comment";
  /** The issue or pull number the subject belongs to. */
  subjectNumber: number;
  /** Set for a comment: the comment's numeric id. */
  commentId?: string;
  login: string;
  content: ReactionContent;
  createdAt: number;
}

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

export interface ReleaseAsset {
  id: string;
  name: string;
  size: number;
  contentType: string;
  /** Relative to the repository's assets directory. */
  path: string;
  downloadCount: number;
  createdAt: number;
}

export interface ReleaseRecord extends Versioned {
  tagName: string;
  name: string;
  body: string;
  draft: boolean;
  prerelease: boolean;
  target: string;
  author: Actor;
  createdAt: number;
  publishedAt?: number;
  assets: ReleaseAsset[];
}

export interface WebhookRecord extends Versioned {
  url: string;
  events: string[];
  active: boolean;
  /** AES-GCM ciphertext; the plaintext secret is never stored. */
  secretCiphertext: string;
  createdAt: number;
  updatedAt: number;
  lastStatus?: number;
  lastDeliveredAt?: number;
}

/**
 * A webhook set on a group rather than on one repository: it receives the events of every
 * repository the group owns. Stored globally because it has no single repository scope.
 */
export interface GroupWebhookRecord extends WebhookRecord {
  group: string;
}

export interface GroupWebhookDeliveryRecord extends WebhookDeliveryRecord {
  group: string;
}

export interface MergeQueueRecord extends Versioned {
  pullNumber: number;
  /** The head the enqueue saw; a later push fails the entry instead of merging it. */
  headSha: string;
  baseRef: string;
  enqueuedBy: Actor;
  enqueuedAt: number;
  state: "queued" | "merging" | "merged" | "failed" | "cancelled";
  error?: string;
  mergeCommit?: string;
  updatedAt: number;
}

export interface WebhookDeliveryRecord extends Versioned {
  webhookId: string;
  event: string;
  action?: string;
  /** 0 means the request never produced an HTTP response. */
  status: number;
  ok: boolean;
  durationMs: number;
  /** JSON payload that was sent, bounded when recorded. */
  requestBody: string;
  responseBody: string;
  error?: string;
  redeliveryOf?: string;
  /** The stable delivery GUID shared by every attempt of one queued delivery. */
  deliveryId?: string;
  /** 1-based attempt number; absent for a single direct delivery. */
  attempt?: number;
  /**
   * A refusal retrying cannot fix: an SSRF rejection, an invalid URL, an undecryptable
   * secret, or a 4xx that is not 408/429. The queue stops instead of spending its cap on
   * a request the receiver has already answered.
   */
  permanent?: boolean;
  createdAt: number;
}

export interface RevocationRecord extends Versioned {
  sub: string;
  exp: number;
  revokedAt: number;
  reason?: string;
}

/**
 * One personal access token (0067). The secret is deliberately absent: the registry keeps
 * only its hash, in a column the record shape cannot carry, so a record that travels
 * through the API or a page cannot leak a credential by accident.
 *
 * `name` is the label the person typed. It is not a display name and never becomes one in
 * the claims the token verifies to.
 */
export interface AccessTokenRecord extends Versioned {
  name: string;
  sub: string;
  login: string;
  groups: string[];
  /** What the token was minted for. The REST and Git surfaces enforce this list (0069). */
  scopes: string[];
  createdAt: number;
  /** Unix seconds. There is no "never expires": a row that outlives its creator is a debt. */
  expiresAt: number;
  lastUsedAt?: number;
  revokedAt?: number;
}

/**
 * The token registry (0067).
 *
 * A dedicated interface rather than a `Collection` because two of its operations are not
 * record reads or writes: lookup by hash, which is the one query every request runs, and a
 * rate-limited last-used stamp that must not rewrite the row it touches.
 */
export interface TokenRegistry {
  /** Stores the hash; the record shape never carries it. */
  create(record: AccessTokenRecord, hash: string): Promise<AccessTokenRecord>;
  get(id: string): Promise<AccessTokenRecord | undefined>;
  /** The verification lookup. Strong: a revoked token must not authenticate on a lagging read. */
  findByHash(hash: string): Promise<AccessTokenRecord | undefined>;
  /** The tokens one subject holds, newest first. Indexed by `sub`, so the page is not a scan. */
  listFor(sub: string): Promise<AccessTokenRecord[]>;
  /** Returns undefined when the row was already revoked; a second revoke is harmless. */
  revoke(id: string, at: number): Promise<AccessTokenRecord | undefined>;
  /** At most one write per five-minute bucket, and never fatal to the request. */
  touch(id: string, at: number): Promise<void>;
}

export interface CounterRecord extends Versioned {
  /** `issue` or `pull`. */
  next: number;
}

/** One API budget window, as a caller sees it in the headers or `/rate_limit` (0069). */
export interface UsageWindow {
  limit: number;
  used: number;
  remaining: number;
  /** Unix seconds at which the window resets. */
  reset: number;
  /** Unix seconds at which the window began; the store's key is (principal, resource). */
  windowStart: number;
  /** False when this request is the one the budget refuses. */
  allowed: boolean;
}

export interface UsageCharge {
  /** The account subject, or `ip:<address>` for an unauthenticated caller. */
  principal: string;
  /** `core`, `search` or `graphql`. */
  resource: string;
  limit: number;
  /** The fixed window's length. Every request maps its own clock to the same boundary. */
  windowSeconds: number;
  now: number;
}

/**
 * API budgets (0069). The counter lives in the store, not in a process, so a request
 * answered by one replica is visibly spent on the next.
 */
export interface ApiUsageStore {
  /**
   * Charges one request. Atomic in one statement: a conditional upsert returns the new
   * count, or no row when this request is already over budget. A denial therefore writes
   * nothing and cannot leave the counter past its limit.
   */
  charge(input: UsageCharge): Promise<UsageWindow>;
  /** Reads a window without spending from it, for `/rate_limit`. */
  peek(input: UsageCharge): Promise<UsageWindow>;
}

/**
 * How a list route narrows a collection (performance.md).
 *
 * Declared once so `listPage` and `count` evaluate the same predicate: a page and its
 * total cannot describe different sets. A route that cannot express its query as one of
 * these fields does not build a partial one — it scans `list()`, exactly as before.
 */
export interface RecordFilter {
  /** Exact equality on `state`; absent for `state=all`. */
  state?: string;
  /**
   * Every state except this one. A pull request is `open`, `closed` or `merged` and
   * GitHub's `closed` bucket holds the last two, so the route says `not open`.
   */
  stateNot?: string;
  /** Every one of these names must be on the record. Compared case-insensitively. */
  labels?: readonly string[];
  /** A milestone number, or `none` for records that carry no milestone. */
  milestone?: number | "none";
  /** An assignee login, or `none` for records with no assignees. */
  assignee?: string | "none";
  /** The author's login. */
  author?: string;
  /** A pull request's head branch, as the route resolved it. */
  head?: string;
  /** A pull request's base branch. */
  base?: string;
}

/** The field and direction a list route orders by. */
export interface RecordOrder {
  field: "createdAt" | "updatedAt" | "commentCount";
  direction: "asc" | "desc";
}

export interface ListPage {
  limit: number;
  offset: number;
  filter: RecordFilter;
  order: RecordOrder;
}

/**
 * A collection of versioned records.
 *
 * Asynchronous because the store is remote (0007): a replica holds no projection to read
 * from, so every access is a query. The semantics are unchanged — compare-and-set on an
 * expected version, strictly increasing versions, a duplicate insert is a conflict.
 */
export interface Collection<T extends Versioned> {
  get(id: string): Promise<T | undefined>;
  list(): Promise<T[]>;
  /** The named records, in the collection's own order. One read, not one per id. */
  listByIds(ids: readonly string[]): Promise<T[]>;
  /** `expectedVersion` 0 means "must not exist"; undefined means "no check". */
  put(record: T, expectedVersion?: number): Promise<T>;
  delete(id: string, expectedVersion?: number): Promise<void>;
  nextVersion(id: string): Promise<number>;
  has(id: string): Promise<boolean>;
  size(): Promise<number>;
  /**
   * One page of the records a filter selects, ordered exactly as the route's in-memory
   * sort ordered the same records, without loading the ones before the page. Absent when
   * a store cannot narrow itself; the route then reads `list()` and slices it.
   */
  listPage?(page: ListPage): Promise<T[]>;
  /** How many records `listPage` would page through for the same filter. */
  count?(filter?: RecordFilter): Promise<number>;
}

export interface RepoStore {
  readonly key: string;
  /** Where this repository's uploaded bytes live (0024): the bucket, or the volume. */
  readonly objects: ObjectStore;
  readonly issues: Collection<IssueRecord>;
  readonly comments: Collection<CommentRecord>;
  /** Emoji on this repository's issues, pulls and comments (0081). */
  readonly reactions: Collection<ReactionRecord>;
  /** Which issue waits on which (0082). */
  readonly dependencies: Collection<DependencyRecord>;
  /** Boards, their columns and their cards (0085). */
  readonly projects: Collection<ProjectRecord>;
  readonly projectCards: Collection<ProjectCardRecord>;
  readonly pulls: Collection<PullRecord>;
  readonly reviews: Collection<ReviewRecord>;
  readonly reviewComments: Collection<ReviewCommentRecord>;
  readonly labels: Collection<LabelRecord>;
  readonly milestones: Collection<MilestoneRecord>;
  readonly protections: Collection<ProtectionRecord>;
  readonly stars: Collection<StarRecord>;
  readonly watches: Collection<WatchRecord>;
  readonly releases: Collection<ReleaseRecord>;
  readonly webhooks: Collection<WebhookRecord>;
  readonly webhookDeliveries: Collection<WebhookDeliveryRecord>;
  readonly mergeQueue: Collection<MergeQueueRecord>;
  readonly checkRuns: Collection<CheckRunRecord>;
  readonly statuses: Collection<StatusRecord>;
  readonly runs: Collection<RunRecord>;
  readonly jobs: Collection<JobRecord>;
  readonly artifacts: Collection<ArtifactRecord>;
  /**
   * The issues this pull's own text asks to close on merge (0078).
   *
   * Absent on the JSONL double, which keeps no link rows; a merge there closes nothing,
   * which is the same as a pull whose text named none.
   */
  closingLinks?(number: number): Promise<number[]>;
  /** Directory for job logs and artifacts, created on demand. */
  runDir(runId: string): string;
  readonly counters: Collection<CounterRecord>;
  /**
   * Allocate the next issue or pull number — one shared sequence, as GitHub's is. Safe with
   * one writer (D7).
   */
  allocate(kind: "issue" | "pull" | "milestone" | "run"): Promise<number>;
  /** Directory for release assets, created on demand. */
  assetsDir(releaseId: string): string;
  /**
   * The references recorded on one record's text (0071), same repository first.
   *
   * Absent on the JSONL double, which keeps no link rows; a reader there sees no Linked
   * section rather than a scan of every body.
   */
  readonly links?: (number: number) => Promise<IssueLink[]>;
  /**
   * How many comments each of these subjects holds, keyed by subject number — one grouped
   * query for a page instead of reading every comment to count them (performance.md).
   * Absent on the JSONL double, which counts its own comment list.
   */
  readonly commentCounts?: (
    type: "issue" | "pull",
    numbers: readonly number[],
  ) => Promise<Map<number, number>>;
  flush(): Promise<void>;
  corruption(): string | undefined;
}

/**
 * Everything the audit log (D36) records. A closed set on purpose: a typo in an action
 * name would make a record unfindable, so the compiler checks every call site instead.
 */
export const AUDIT_ACTIONS = [
  "session.login",
  "session.logout",
  "session.revoke",
  "session.settings",
  "device.approve",
  "token.create",
  "token.revoke",
  "profile.avatar",
  "profile.delete",
  "email.add",
  "email.verify",
  "user.follow",
  "user.block",
  "passkey.register",
  "passkey.delete",
  "signing_key.add",
  "signing_key.remove",
  "identity.link",
  "identity.provider",
  "identity.settings",
  "identity.email_code",
  "identity.recovery",
  "identity.sign_in_code",
  "account.create",
  "repo.create",
  "repo.update",
  "repo.delete",
  "protection.update",
  "protection.delete",
  "approval_rules.update",
  "approval_rules.delete",
  "pull.merge",
  "review.submit",
  "review.dismiss",
  "issue.delete",
  "issue.lock",
  "issue.dependency",
  "project.create",
  "project.update",
  "project.delete",
  "project.card",
  "reaction.add",
  "reaction.remove",
  "issue.close",
  "group.create",
  "group.update",
  "group.membership",
  "group.delete",
  "team.create",
  "team.update",
  "team.delete",
  "team.membership",
  "team.repositories",
  "collaborator.update",
  "collaborator.delete",
  "webhook.create",
  "webhook.update",
  "webhook.delete",
  "webhook.redeliver",
  "mirror.update",
  "mirror.fetch",
  "mirror.push",
  "run.create",
  "run.cancel",
  "admin.revoke",
  "import.repository",
  "import.record",
] as const;

/**
 * Every action the log can hold.
 *
 * Derived from the list rather than written twice: the audit page offers these as filters,
 * and a hardcoded second copy is how half the actions end up unfilterable.
 */
export type AuditAction = (typeof AUDIT_ACTIONS)[number];
/**
 * One audit record. Immutable, append-only, never rewritten: `version` is always 1.
 *
 * `detail` holds primitives only and never a credential — `recordAudit` drops any key
 * that looks like one, because an audit log that leaks a token is worse than none.
 */
export interface AuditRecord extends Versioned {
  version: 1;
  at: number;
  actor: { sub: string; login: string };
  action: AuditAction;
  /** Repository or group key; empty for instance-wide actions. */
  scope: string;
  /** What was acted on, in a form a person can read: `octocat/korrekt#12`. */
  target: string;
  ip?: string;
  userAgent?: string;
  detail?: Record<string, string | number | boolean>;
}

/**
 * One queued message (D37). The queue is drained by the single writer, so an attempt has
 * no concurrency to reason about; `nextAttemptAt` is what makes a backoff observable.
 */
export interface OutboxRecord extends Versioned {
  to: string;
  from: string;
  subject: string;
  text: string;
  html?: string;
  createdAt: number;
  attempts: number;
  nextAttemptAt: number;
  status: "queued" | "sent" | "failed";
  lastError?: string;
  sentAt?: number;
  /** What this message is about, so the delivery log reads like a sentence. */
  about?: string;
}

/** One queued unit of work claimed under a lease (0007, 0025, 0040). */
export interface LeaseEntry {
  id: string;
  kind: string;
  scope: string;
  payload: string;
  state: string;
  leaseOwner: string | null;
  leaseExpiresAt: number | null;
  attempts: number;
  dedupeKey: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface LeaseEnqueueInput {
  kind: string;
  scope?: string;
  /** Opaque to the store: a delivery keeps its own job JSON here. */
  payload: string;
  /** Defaults to `queued`. */
  state?: string;
  dedupeKey?: string;
  id?: string;
  now?: number;
}

export interface LeaseClaimOptions {
  kind: string;
  owner: string;
  now?: number;
  ttlSeconds?: number;
  /** Only rows in this state are claimed. Defaults to `queued`. */
  state?: string;
  scope?: string;
}

export interface ClaimByIdOptions {
  owner: string;
  now?: number;
  ttlSeconds?: number;
  /** When given, the row is only claimed while it is in this state. */
  state?: string;
}

/**
 * The lease API the queues need, named structurally so a JSONL-only test store can leave
 * it out and a SQL store satisfies it without either importing the other.
 *
 * Claiming is a conditional UPDATE on the store side, not read-then-write: two replicas
 * that race for a row both run it and exactly one wins (0026).
 */
export interface LeaseQueue {
  enqueue(input: LeaseEnqueueInput): Promise<LeaseEntry>;
  claim(options: LeaseClaimOptions): Promise<LeaseEntry | undefined>;
  /**
   * Claims one named row, for work whose identity is the row (a merge-queue entry) rather
   * than "the next thing in the queue". Same conditional UPDATE as `claim`.
   */
  claimById(id: string, options: ClaimByIdOptions): Promise<LeaseEntry | undefined>;
  renew(
    id: string,
    owner: string,
    options?: { now?: number; ttlSeconds?: number },
  ): Promise<boolean>;
  release(id: string, owner: string, options?: { state?: string; now?: number }): Promise<boolean>;
  reap(options?: { now?: number; kind?: string; state?: string }): Promise<number>;
  list(filter?: { kind?: string; scope?: string; state?: string }): Promise<LeaseEntry[]>;
  get(id: string): Promise<LeaseEntry | undefined>;
}

export interface Store {
  readonly repositories: Collection<RepositoryMeta>;
  readonly revocations: Collection<RevocationRecord>;
  readonly notifications: Collection<NotificationRecord>;
  readonly users: Collection<UserRecord>;
  readonly groups: Collection<GroupRecord>;
  readonly collaborators: Collection<CollaboratorRecord>;
  readonly teams: Collection<TeamRecord>;
  readonly deviceCodes: Collection<DeviceCodeRecord>;
  readonly audit: Collection<AuditRecord>;
  readonly outbox: Collection<OutboxRecord>;
  readonly avatars: Collection<AvatarRecord>;
  readonly sessions: Collection<SessionRecord>;
  readonly follows: Collection<FollowRecord>;
  /** Blocks, by blocker and blocked login (0087). */
  readonly blocks: Collection<BlockRecord>;
  /** Boards owned by an organisation rather than a repository (0088). */
  readonly groupProjects: Collection<ProjectRecord>;
  readonly groupProjectCards: Collection<ProjectCardRecord>;
  /** OpenPGP signing keys, by login (0086). */
  readonly gpgKeys: Collection<GpgKeyRecord>;
  /** SSH signing keys, by login (0086). */
  readonly sshSigningKeys: Collection<SshSigningKeyRecord>;
  readonly groupWebhooks: Collection<GroupWebhookRecord>;
  readonly groupWebhookDeliveries: Collection<GroupWebhookDeliveryRecord>;
  /**
   * Personal access tokens (0067). Absent on the JSONL store the hook-only tests use, which
   * has nowhere to keep a token row and therefore keeps the signed path as its only
   * credential; a `k1_` token with no registry is refused rather than guessed at.
   */
  readonly tokens?: TokenRegistry;
  /**
   * API budgets (0069). Absent on the JSONL double, which is a test and hook-only shape;
   * the API then keeps a process-local counter, and every deployment that serves people
   * injects this one (0007).
   */
  readonly usage?: ApiUsageStore;
  /**
   * Queue entries claimed under a lease (0025 webhooks, 0040 mail). Absent on the JSONL
   * store tests use, which is what keeps those tests from needing a schema migration.
   */
  readonly leases?: LeaseQueue;
  /** Directory for uploaded avatars, created on demand. */
  avatarDir(): string;
  /** Where uploaded bytes live (0024): Korrekt's bucket, or the data volume. */
  readonly objects: ObjectStore;
  repo(key: string): RepoStore;
  /** Snapshot every bucket. Called on a threshold and on shutdown. */
  flush(): Promise<void>;
  close(): Promise<void>;
  /** A corrupt tail on any log, if one was found. */
  corruption(): string | undefined;
}
