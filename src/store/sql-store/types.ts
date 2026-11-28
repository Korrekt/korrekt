/**
 * The store on rqlite (0007): the shapes a caller sees.
 *
 * Every record is a row. The collection names are the `kind` column and a repository
 * key is the `scope`, so two repositories cannot see each other's issues without the
 * query ever needing a join. Records keep their JSON in `doc`, which lets the
 * application keep the shapes in types.ts while the store does the indexing.
 */

import type { ObjectStore } from "../objects";
import type { IndexedComment, IssueCandidateInput, ScopeCandidates } from "../search-index";
import type { AsyncCollection, SqlAuditCollection } from "../sql-collection";
import type { SqlDriver } from "../sql";
import type {
  ApiUsageStore,
  ArtifactRecord,
  AuditRecord,
  AvatarRecord,
  BlockRecord,
  CheckRunRecord,
  CollaboratorRecord,
  CommentRecord,
  CounterRecord,
  DependencyRecord,
  DeviceCodeRecord,
  FollowRecord,
  GpgKeyRecord,
  GroupRecord,
  GroupWebhookDeliveryRecord,
  GroupWebhookRecord,
  IssueLink,
  IssueRecord,
  JobRecord,
  LabelRecord,
  MergeQueueRecord,
  MilestoneRecord,
  NotificationRecord,
  OutboxRecord,
  ProjectCardRecord,
  ProjectRecord,
  ProtectionRecord,
  PullRecord,
  ReactionRecord,
  ReleaseRecord,
  RepositoryMeta,
  RelationTable,
  ReviewCommentRecord,
  ReviewRecord,
  RevocationRecord,
  RunRecord,
  SessionRecord,
  SshSigningKeyRecord,
  StarRecord,
  StatusRecord,
  TeamRecord,
  TokenRegistry,
  UserRecord,
  Versioned,
  WatchRecord,
  WebhookDeliveryRecord,
  WebhookRecord,
} from "../types";
import type { LeaseTable } from "./leases";

export type AllocateKind = "issue" | "pull" | "milestone" | "run";

export interface SqlRepoStore {
  readonly key: string;
  readonly objects: ObjectStore;
  readonly issues: AsyncCollection<IssueRecord>;
  readonly comments: AsyncCollection<CommentRecord>;
  readonly reactions: AsyncCollection<ReactionRecord>;
  readonly dependencies: AsyncCollection<DependencyRecord>;
  readonly projects: AsyncCollection<ProjectRecord>;
  readonly projectCards: AsyncCollection<ProjectCardRecord>;
  readonly pulls: AsyncCollection<PullRecord>;
  readonly reviews: AsyncCollection<ReviewRecord>;
  readonly reviewComments: AsyncCollection<ReviewCommentRecord>;
  readonly labels: AsyncCollection<LabelRecord>;
  readonly milestones: AsyncCollection<MilestoneRecord>;
  readonly protections: AsyncCollection<ProtectionRecord>;
  readonly stars: AsyncCollection<StarRecord>;
  readonly watches: AsyncCollection<WatchRecord>;
  readonly releases: AsyncCollection<ReleaseRecord>;
  readonly webhooks: AsyncCollection<WebhookRecord>;
  readonly webhookDeliveries: AsyncCollection<WebhookDeliveryRecord>;
  readonly mergeQueue: AsyncCollection<MergeQueueRecord>;
  readonly checkRuns: AsyncCollection<CheckRunRecord>;
  readonly statuses: AsyncCollection<StatusRecord>;
  readonly runs: AsyncCollection<RunRecord>;
  readonly jobs: AsyncCollection<JobRecord>;
  readonly artifacts: AsyncCollection<ArtifactRecord>;
  readonly counters: AsyncCollection<CounterRecord>;
  /**
   * The next number, allocated by one atomic upsert. Issues and pull requests share the
   * sequence: `/issues/N` and `/pulls/N` must be the same object's two views.
   */
  allocate(kind: AllocateKind): Promise<number>;
  /**
   * The references recorded on one record's text (0071), same repository first.
   *
   * A reference is a row written with the text that made it, so this is one indexed read.
   * A target that no longer exists is dropped rather than drawn: a link to a deleted record
   * is not a fact about anything.
   */
  links(number: number): Promise<IssueLink[]>;
  /**
   * Resolve a batch of issue or pull numbers in this repository to the metadata a link row
   * draws. The links route calls it only for a repository the caller may read (0090).
   */
  resolveLinks(
    numbers: readonly number[],
  ): Promise<
    Map<number, { kind: "issue" | "pull"; title: string; state: string; draft?: boolean }>
  >;
  /**
   * The issues this pull's own text asks to close on merge (0078). Only the pull's title
   * and body count: a comment that says `fixes #3` is a person talking, not the pull.
   */
  closingLinks(number: number): Promise<number[]>;
  /**
   * Comment counts for a page of subjects, in one grouped query.
   *
   * `kind = 'comments'` is written as a literal rather than bound so SQLite can prove the
   * partial index from 0011 applies; reading all the comments to count them per issue was
   * most of the issue list's cost (performance.md).
   */
  commentCounts(type: "issue" | "pull", numbers: readonly number[]): Promise<Map<number, number>>;
  /** Until uploads move to object storage (0024), logs and assets are still files. */
  runDir(runId: string): string;
  assetsDir(releaseId: string): string;
  /** No projection to flush. Kept so a caller written against Store compiles. */
  flush(): Promise<void>;
  /** Nothing can be corrupt that SQL accepted. Kept for the same reason. */
  corruption(): string | undefined;
}

export interface SearchHit {
  kind: string;
  scope: string;
  id: string;
}

export interface SearchInput {
  /** Free-text terms; every term must appear (0023). */
  terms: string[];
  kinds?: string[];
  scope?: string;
  limit?: number;
}

export interface SqlStore {
  readonly objects: ObjectStore;
  readonly collaborators: AsyncCollection<CollaboratorRecord>;
  readonly repositories: AsyncCollection<RepositoryMeta>;
  readonly revocations: AsyncCollection<RevocationRecord>;
  /**
   * Relations between two issues, either end possibly in another repository (0110).
   * Deployment-wide because the row belongs to neither end's repository.
   */
  readonly relations: RelationTable;
  readonly notifications: AsyncCollection<NotificationRecord>;
  readonly users: AsyncCollection<UserRecord>;
  readonly groups: AsyncCollection<GroupRecord>;
  readonly teams: AsyncCollection<TeamRecord>;
  readonly deviceCodes: AsyncCollection<DeviceCodeRecord>;
  readonly audit: SqlAuditCollection;
  readonly outbox: AsyncCollection<OutboxRecord>;
  readonly avatars: AsyncCollection<AvatarRecord>;
  readonly sessions: AsyncCollection<SessionRecord>;
  readonly follows: AsyncCollection<FollowRecord>;
  /** Blocks, by blocker and blocked login (0087). */
  readonly blocks: AsyncCollection<BlockRecord>;
  /** Boards owned by an organisation rather than a repository (0088). */
  readonly groupProjects: AsyncCollection<ProjectRecord>;
  readonly groupProjectCards: AsyncCollection<ProjectCardRecord>;
  /** OpenPGP and SSH signing keys, by login (0086). */
  readonly gpgKeys: AsyncCollection<GpgKeyRecord>;
  readonly sshSigningKeys: AsyncCollection<SshSigningKeyRecord>;
  readonly groupWebhooks: AsyncCollection<GroupWebhookRecord>;
  readonly groupWebhookDeliveries: AsyncCollection<GroupWebhookDeliveryRecord>;
  /** Personal access tokens (0067), kept in their own table so lookup is by hash. */
  readonly tokens: TokenRegistry;
  /** API budgets (0069), in the store so every replica spends the same counter. */
  readonly usage: ApiUsageStore;
  /** One repository's change revision, from one query (0096, 0098). */
  repositoryRevision(scope: string): Promise<{ total: number; latest?: number }>;
  /** Append-only; there is no update path and `delete` throws. */
  appendAudit(record: AuditRecord): Promise<AuditRecord>;
  /**
   * One write: the record and the audit row that explains it (0038). Used where the
   * caller has no HTTP context — the merge path runs from REST, GraphQL and the queue —
   * and where a compare-and-set loop must retry both halves together.
   */
  putWithAudit<T extends Versioned>(
    collection: AsyncCollection<T>,
    record: T,
    expectedVersion: number | undefined,
    audit: AuditRecord,
  ): Promise<T>;
  /** Queue entries claimed under a lease (0026). */
  readonly leases: LeaseTable;
  /** The schema version the store holds, for the upgrade gate and diagnostics. */
  schemaVersion(): Promise<number>;
  /**
   * Full-text search over the indexed kinds (0023). A term is quoted for FTS5, so a
   * caller's punctuation cannot turn into query syntax.
   */
  search(input: SearchInput): Promise<SearchHit[]>;
  /**
   * Subjects the issue/pull candidate index can nominate for these terms (0070).
   * `undefined` means the index cannot answer and the caller must scan.
   */
  searchIssueCandidates(
    input: IssueCandidateInput,
  ): Promise<Map<string, ScopeCandidates> | undefined>;
  /** Comment fragments the matcher needs, for the subjects the index nominated. */
  searchIndexedComments(input: {
    scope: string;
    subjects: Array<{ kind: "issue" | "pull"; subject: string }>;
  }): Promise<Map<string, IndexedComment[]>>;
  avatarDir(): string;
  repo(key: string): SqlRepoStore;
  flush(): Promise<void>;
  close(): Promise<void>;
  corruption(): string | undefined;
}

export interface SqlStoreOptions {
  driver: SqlDriver;
  /** Seconds since the epoch, as the rest of the application uses. */
  now: () => number;
  /** The schema this binary speaks. Defaults to the bundled version. */
  expectedVersion?: number;
  /**
   * Base for job logs and for the volume backend of uploads. The rows never hold a path
   * outside their own records; 0024 puts the bytes in a bucket when one is configured.
   */
  dataDir?: string;
  /** Korrekt's bucket; absent means the data volume (the pre-0024 shape). */
  objects?: ObjectStore;
}
