/**
 * Review state and the small amount of metadata Korrekt owns (D7).
 *
 * Enroute owns repositories, refs and objects (D6). These records are the
 * things it deliberately does not: issues, pull requests, comments, reviews,
 * labels, protection rules and the operational records around them.
 *
 * Split by domain; this barrel is the module the rest of the application imports.
 */

export type { Actor, Versioned } from "./core";
export type {
  MirrorCredentials,
  MirrorRecord,
  MirrorRefChange,
  MirrorRefRejection,
  MirrorRefSpec,
  MirrorRunRecord,
} from "./mirror";
export type { Visibility } from "./visibility";
export { VISIBILITIES, VISIBILITY_LABELS, isVisibility, visibilityOf } from "./visibility";
export type { RepositoryMeta } from "./repository";
export type { Attachment } from "./attachments";
export type {
  CommentRecord,
  CounterRecord,
  DependencyRecord,
  IssueLink,
  IssueParentRecord,
  IssuePriority,
  IssueRecord,
  LabelRecord,
  MilestoneRecord,
} from "./issues";
export { PRIORITIES, parentId } from "./issues";
export type { AtomicRelationTable, RelationKind, RelationRecord, RelationTable } from "./relations";
export { relationId } from "./relations";
export type {
  MergeQueueRecord,
  ProtectionRecord,
  PullRecord,
  PullStats,
  ReviewCommentRecord,
  ReviewRecord,
  ReviewState,
  TeamApprovalRuleRecord,
} from "./pulls";
export type {
  ArtifactRecord,
  CheckConclusion,
  CheckRunRecord,
  CheckStatus,
  JobRecord,
  JobStatus,
  RunRecord,
  RunStatus,
  StatusRecord,
} from "./pipeline";
export type {
  AvatarRecord,
  BlockRecord,
  EmailAddress,
  FollowRecord,
  GpgKeyRecord,
  HomeDestination,
  NotificationPrefs,
  NotificationReason,
  NotificationRecord,
  ReactionContent,
  SessionRecord,
  SshSigningKeyRecord,
  StarRecord,
  UserRecord,
  WatchRecord,
} from "./people";
export { HOME_DESTINATIONS, REACTION_CONTENTS } from "./people";
export type { ProjectCardRecord, ProjectColumn, ProjectRecord, ReactionRecord } from "./projects";
export type {
  CollaboratorRecord,
  GroupRecord,
  TeamGrant,
  TeamPermission,
  TeamRecord,
} from "./groups";
export type { DeviceCodeRecord, RevocationRecord } from "./auth";
export type { ReleaseAsset, ReleaseRecord } from "./releases";
export type {
  GroupWebhookDeliveryRecord,
  GroupWebhookRecord,
  WebhookDeliveryRecord,
  WebhookRecord,
} from "./webhooks";
export type { AccessTokenRecord, TokenRegistry } from "./tokens";
export type { ApiUsageStore, UsageCharge, UsageWindow } from "./usage";
export type { AuditAction, AuditRecord, OutboxRecord } from "./audit";
export { AUDIT_ACTIONS } from "./audit";
export type {
  ClaimByIdOptions,
  LeaseClaimOptions,
  LeaseEnqueueInput,
  LeaseEntry,
  LeaseQueue,
} from "./leases";
export type { Collection, ListPage, RecordFilter, RecordOrder } from "./collections";
export type { RepoStore, Store } from "./stores";
