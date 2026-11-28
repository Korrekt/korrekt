/** The two store shapes: one repository's records, and everything deployment-wide. */

import type { ObjectStore } from "../objects";
import type { AuditRecord, OutboxRecord } from "./audit";
import type { DeviceCodeRecord, RevocationRecord } from "./auth";
import type { Collection } from "./collections";
import type { CollaboratorRecord, GroupRecord, TeamRecord } from "./groups";
import type {
  CommentRecord,
  CounterRecord,
  DependencyRecord,
  IssueLink,
  IssueParentRecord,
  IssueRecord,
  LabelRecord,
  MilestoneRecord,
} from "./issues";
import type { LeaseQueue } from "./leases";
import type {
  BlockRecord,
  AvatarRecord,
  FollowRecord,
  GpgKeyRecord,
  NotificationRecord,
  SessionRecord,
  SshSigningKeyRecord,
  StarRecord,
  UserRecord,
  WatchRecord,
} from "./people";
import type {
  ArtifactRecord,
  CheckRunRecord,
  JobRecord,
  RunRecord,
  StatusRecord,
} from "./pipeline";
import type { ProjectCardRecord, ProjectRecord, ReactionRecord } from "./projects";
import type {
  MergeQueueRecord,
  ProtectionRecord,
  PullRecord,
  ReviewCommentRecord,
  ReviewRecord,
} from "./pulls";
import type { ReleaseRecord } from "./releases";
import type { RepositoryMeta } from "./repository";
import type { RelationTable } from "./relations";
import type { TokenRegistry } from "./tokens";
import type { ApiUsageStore } from "./usage";
import type {
  GroupWebhookDeliveryRecord,
  GroupWebhookRecord,
  WebhookDeliveryRecord,
  WebhookRecord,
} from "./webhooks";
import type { Versioned } from "./core";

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
  /** Which issue's subtask this one is (0093). */
  readonly issueParents: Collection<IssueParentRecord>;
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
   * Resolve a batch of issue or pull numbers in this repository to the metadata a link row
   * draws. The links route calls it only for a repository the caller may read (0090).
   */
  readonly resolveLinks?: (
    numbers: readonly number[],
  ) => Promise<
    Map<number, { kind: "issue" | "pull"; title: string; state: string; draft?: boolean }>
  >;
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

export interface Store {
  readonly repositories: Collection<RepositoryMeta>;
  readonly revocations: Collection<RevocationRecord>;
  /**
   * Relations between two issues, either end possibly in another repository (0110).
   *
   * Deployment-wide because the row belongs to neither end's repository: kept in one, the
   * other side would have to scan every repository it can see to answer its half.
   */
  readonly relations: RelationTable;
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
  /**
   * One repository's change revision for the console's feed (0096, 0098): how many records
   * of the kinds a console shows the repository holds, and the newest write among them.
   * One query on a store with a records table; the JSONL double walks its projection,
   * which is already in memory. Absent means the page draws no feed.
   */
  repositoryRevision?(scope: string): Promise<{ total: number; latest?: number }>;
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
