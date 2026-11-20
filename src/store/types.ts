/**
 * Review state and the small amount of metadata Korrekt owns (D7).
 *
 * Enroute owns repositories, refs and objects (D6). These records are the
 * things it deliberately does not: issues, pull requests, comments, reviews,
 * labels, protection rules and the operational records around them.
 */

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
  | { kind: "basic"; username: string; password: string }
  | { kind: "bearer"; token: string };

export interface MirrorRefChange {
  ref: string;
  change: "updated" | "deleted";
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
 * A pull mirror (D44): the upstream is the source of truth for the prefixes it names, and
 * clients may not push here. Absent means the repository is an ordinary one.
 */
export interface MirrorRecord {
  /** Smart HTTP git URL, e.g. `https://github.com/acme/widgets.git`. */
  upstream: string;
  /** Ref name prefixes to mirror, each starting with `refs/`. Never empty. */
  prefixes: string[];
  /** Seconds between attempts, measured from the last attempt's start. */
  intervalSeconds: number;
  credentials?: MirrorCredentials;
  createdBy: Actor;
  createdAt: number;
  updatedAt: number;
  lastRun?: MirrorRunRecord;
  /** Consecutive failed attempts; reset by a success. Legible staleness, not a counter for its own sake. */
  consecutiveFailures?: number;
}

export interface RepositoryMeta extends Versioned {
  key: string;
  description: string;
  /** A project fact, like the description: `gh repo edit --homepage`. */
  homepage?: string;
  /** Lowercase, hyphenated, at most twenty — GitHub's own limits. */
  topics?: string[];
  private: boolean;
  archived: boolean;
  defaultBranch: string;
  createdAt: number;
  updatedAt: number;
  createdBy: Actor;
  /** Pull mirror configuration (D44). It rides on the repository record, so there is one place a mirror can be. */
  mirror?: MirrorRecord;
  /**
   * The repository this one was forked from, as an `owner/name` key.
   *
   * Recorded on the fork and nowhere else: the fork-of edge is one level deep and the
   * relationship is a fact about the fork, so the parent's record does not grow a list that
   * would have to be kept in step with it. Enroute owns existence (D6) and has no idea what
   * a fork is, so this is the only place the edge can live.
   */
  forkOf?: string;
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

export interface CommentRecord extends Versioned {
  subjectType: "issue" | "pull";
  subjectNumber: number;
  author: Actor;
  body: string;
  createdAt: number;
  updatedAt: number;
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
   * is a branch here, which is also what every record written before forks existed means.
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
export interface FollowRecord extends Versioned {
  follower: string;
  followee: string;
  createdAt: number;
}

export type CheckStatus = "queued" | "in_progress" | "completed";
export type CheckConclusion =
  | "success"
  | "failure"
  | "neutral"
  | "cancelled"
  | "timed_out"
  | "action_required"
  | "skipped";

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
  /** Log chunks are files; the record holds the name. */
  logFile?: string;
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

export interface StarRecord extends Versioned {
  login: string;
  createdAt: number;
}

export interface WatchRecord extends Versioned {
  login: string;
  createdAt: number;
}

export type NotificationReason =
  | "assign"
  | "author"
  | "comment"
  | "review_requested"
  | "mention"
  | "state_change"
  | "merge";

export interface NotificationRecord extends Versioned {
  login: string;
  repo: string;
  subjectType: "issue" | "pull" | "release" | "repository";
  subjectNumber?: number;
  reason: NotificationReason;
  title: string;
  url: string;
  unread: boolean;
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
  createdAt: number;
}

export interface RevocationRecord extends Versioned {
  sub: string;
  exp: number;
  revokedAt: number;
  reason?: string;
}

export interface CounterRecord extends Versioned {
  /** `issue` or `pull`. */
  next: number;
}

export interface Collection<T extends Versioned> {
  get(id: string): T | undefined;
  list(): T[];
  /** `expectedVersion` 0 means "must not exist"; undefined means "no check". */
  put(record: T, expectedVersion?: number): T;
  delete(id: string, expectedVersion?: number): void;
  nextVersion(id: string): number;
  has(id: string): boolean;
}

export interface RepoStore {
  readonly key: string;
  readonly issues: Collection<IssueRecord>;
  readonly comments: Collection<CommentRecord>;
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
  /** Directory for job logs and artifacts, created on demand. */
  runDir(runId: string): string;
  readonly counters: Collection<CounterRecord>;
  /**
   * Allocate the next issue or pull number — one shared sequence, as GitHub's is. Safe with
   * one writer (D7).
   */
  allocate(kind: "issue" | "pull" | "milestone" | "run"): number;
  /** Directory for release assets, created on demand. */
  assetsDir(releaseId: string): string;
  flush(): void;
  corruption(): string | undefined;
}

/**
 * Everything the audit log (D36) records. A closed set on purpose: a typo in an action
 * name would make a record unfindable, so the compiler checks every call site instead.
 */
export type AuditAction =
  | "session.login"
  | "session.logout"
  | "device.approve"
  | "profile.avatar"
  | "profile.delete"
  | "email.add"
  | "email.verify"
  | "session.revoke"
  | "user.follow"
  | "run.create"
  | "run.cancel"
  | "token.create"
  | "token.revoke"
  | "repo.create"
  | "repo.update"
  | "repo.delete"
  | "protection.update"
  | "protection.delete"
  | "mirror.update"
  | "mirror.fetch"
  | "pull.merge"
  | "review.submit"
  | "issue.delete"
  | "issue.lock"
  | "group.create"
  | "group.update"
  | "group.membership"
  | "group.delete"
  | "team.create"
  | "team.update"
  | "team.delete"
  | "team.membership"
  | "team.repositories"
  | "webhook.create"
  | "webhook.update"
  | "webhook.delete"
  | "webhook.redeliver"
  | "admin.revoke";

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

export interface Store {
  readonly repositories: Collection<RepositoryMeta>;
  readonly revocations: Collection<RevocationRecord>;
  readonly notifications: Collection<NotificationRecord>;
  readonly users: Collection<UserRecord>;
  readonly groups: Collection<GroupRecord>;
  readonly teams: Collection<TeamRecord>;
  readonly deviceCodes: Collection<DeviceCodeRecord>;
  readonly audit: Collection<AuditRecord>;
  readonly outbox: Collection<OutboxRecord>;
  readonly avatars: Collection<AvatarRecord>;
  readonly sessions: Collection<SessionRecord>;
  readonly follows: Collection<FollowRecord>;
  readonly groupWebhooks: Collection<GroupWebhookRecord>;
  readonly groupWebhookDeliveries: Collection<GroupWebhookDeliveryRecord>;
  /** Directory for uploaded avatars, created on demand. */
  avatarDir(): string;
  repo(key: string): RepoStore;
  /** Snapshot every bucket. Called on a threshold and on shutdown. */
  flush(): void;
  close(): void;
  /** A corrupt tail on any log, if one was found. */
  corruption(): string | undefined;
}
