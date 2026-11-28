import { existsSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";

import { Bucket } from "../jsonl";
import { DiskObjectStore, type ObjectStore } from "../objects";
import { log } from "../../lib/logger";
import type {
  CollaboratorRecord,
  AuditRecord,
  AvatarRecord,
  ArtifactRecord,
  JobRecord,
  RunRecord,
  CheckRunRecord,
  BlockRecord,
  FollowRecord,
  GpgKeyRecord,
  SshSigningKeyRecord,
  SessionRecord,
  OutboxRecord,
  StatusRecord,
  Collection,
  CommentRecord,
  CounterRecord,
  DependencyRecord,
  DeviceCodeRecord,
  GroupRecord,
  IssueRecord,
  LabelRecord,
  MilestoneRecord,
  NotificationRecord,
  ProjectCardRecord,
  ProjectRecord,
  ProtectionRecord,
  PullRecord,
  ReleaseRecord,
  ReactionRecord,
  RepoStore,
  RepositoryMeta,
  TeamRecord,
  UserRecord,
  ReviewCommentRecord,
  ReviewRecord,
  RevocationRecord,
  StarRecord,
  Store,
  WatchRecord,
  MergeQueueRecord,
  WebhookDeliveryRecord,
  GroupWebhookDeliveryRecord,
  GroupWebhookRecord,
  RelationRecord,
  WebhookRecord,
} from "../types";
import { repoDir } from "./paths";
import { createRepoFactory } from "./repo";
import { JsonlRelations } from "./relations";
import { acquireWriterLock } from "./writer-lock";

/**
 * The JSONL store: an append-only double for route tests, never the application's store
 * (0007). `createJsonlStore` wires the deployment-wide bucket and one bucket per
 * repository; this file is the barrel the rest of the application imports.
 */

export interface JsonlStoreOptions {
  dataDir: string;
  /** Tests create several stores in one process; production never does. */
  lock?: boolean;
  allowCorruptTail?: boolean;
  snapshotThreshold?: number;
  /** Injected by a test that wants to see the bytes; the volume is the default. */
  objects?: ObjectStore;
}

/**
 * Directory removers, one per store instance.
 *
 * A deleted repository must lose its JSONL directory, and the route must not learn the
 * data directory merely to clean up — path derivation and key validation belong here.
 * The map also lets removal drop the in-memory bucket, so a repository recreated under
 * the same key cannot inherit the projection of the one that was deleted.
 */
const removers = new WeakMap<Store, (key: string) => boolean>();

/** Removes a repository's directory. Returns false when there was nothing on disk. */
export function removeRepositoryDirectory(store: Store, key: string): boolean {
  const remove = removers.get(store);
  if (!remove) throw new Error("store was not created by createJsonlStore");
  return remove(key);
}

export function createJsonlStore(options: JsonlStoreOptions): Store {
  const dataDir = options.dataDir;
  mkdirSync(dataDir, { recursive: true });
  const objects = options.objects ?? new DiskObjectStore(dataDir);

  const releaseLock = options.lock === false ? () => {} : acquireWriterLock(dataDir);

  const bucketOptions = {
    allowCorruptTail: options.allowCorruptTail ?? false,
    threshold: options.snapshotThreshold ?? 2000,
  };

  const global = new Bucket(dataDir, "global-snapshot.json", bucketOptions);
  const repositories = global.add<RepositoryMeta>("repositories", "repositories.jsonl");
  const revocations = global.add<RevocationRecord>("revocations", "revocations.jsonl");
  const notifications = global.add<NotificationRecord>("notifications", "notifications.jsonl");
  const users = global.add<UserRecord>("users", "users.jsonl");
  const groups = global.add<GroupRecord>("groups", "groups.jsonl");
  const teams = global.add<TeamRecord>("teams", "teams.jsonl");
  const collaborators = global.add<CollaboratorRecord>("collaborators", "collaborators.jsonl");
  const deviceCodes = global.add<DeviceCodeRecord>("deviceCodes", "device-codes.jsonl");
  const audit = global.add<AuditRecord>("audit", "audit.jsonl");
  const outbox = global.add<OutboxRecord>("outbox", "outbox.jsonl");
  const avatars = global.add<AvatarRecord>("avatars", "avatars.jsonl");
  const sessions = global.add<SessionRecord>("sessions", "sessions.jsonl");
  const follows = global.add<FollowRecord>("follows", "follows.jsonl");
  const blocks = global.add<BlockRecord>("blocks", "blocks.jsonl");
  const groupProjects = global.add<ProjectRecord>("groupProjects", "group-projects.jsonl");
  const groupProjectCards = global.add<ProjectCardRecord>(
    "groupProjectCards",
    "group-project-cards.jsonl",
  );
  const gpgKeys = global.add<GpgKeyRecord>("gpgKeys", "gpg-keys.jsonl");
  const sshSigningKeys = global.add<SshSigningKeyRecord>(
    "sshSigningKeys",
    "ssh-signing-keys.jsonl",
  );
  const groupWebhooks = global.add<GroupWebhookRecord>("groupWebhooks", "group-webhooks.jsonl");
  const groupWebhookDeliveries = global.add<GroupWebhookDeliveryRecord>(
    "groupWebhookDeliveries",
    "group-webhook-deliveries.jsonl",
  );
  // A relation belongs to neither end's repository, so it sits with the global records
  // (0110).
  const relationRecords = global.add<RelationRecord>("relations", "relations.jsonl");
  global.load();

  const relations = new JsonlRelations(relationRecords);

  const repos = new Map<string, RepoStore>();

  const repo = createRepoFactory({ dataDir, objects, repos, bucketOptions });

  /**
   * The JSONL double's revision (0098): the same kinds a console draws, walked in memory.
   * The SQL store answers this in one query because a poll must not scan a table; this
   * store is the test and hook-only shape, where the projection is already in memory and
   * the walk is the answer.
   */
  async function repositoryRevision(scope: string) {
    const bucket = repo(scope);
    let total = 0;
    let latest: number | undefined;
    // A review is written once and never edited, so it carries only `submittedAt`; a
    // review comment carries `createdAt`. The records table's `updated_at` is that same
    // moment, which is why the SQL store needs no special case (0098).
    const count = async (
      rows: Promise<Array<{ updatedAt?: number; createdAt?: number; submittedAt?: number }>>,
    ) => {
      for (const row of await rows) {
        total += 1;
        const at = row.updatedAt ?? row.submittedAt ?? row.createdAt;
        if (at !== undefined && (latest === undefined || at > latest)) latest = at;
      }
    };
    await count(bucket.issues.list());
    await count(bucket.pulls.list());
    await count(bucket.comments.list());
    await count(bucket.reviews.list());
    await count(bucket.reviewComments.list());
    await count(bucket.projectCards.list());
    return { total, ...(latest !== undefined ? { latest } : {}) };
  }

  const store: Store = {
    objects,
    repositories,
    revocations,
    relations,
    notifications,
    users,
    groups,
    teams,
    collaborators,
    deviceCodes,
    audit,
    outbox,
    avatars,
    sessions,
    follows,
    blocks,
    groupProjects,
    groupProjectCards,
    gpgKeys,
    sshSigningKeys,
    groupWebhooks,
    groupWebhookDeliveries,
    repo,
    repositoryRevision,

    avatarDir() {
      const dir = join(dataDir, "avatars");
      mkdirSync(dir, { recursive: true });
      return dir;
    },

    async flush() {
      await global.flush();
      for (const state of repos.values()) await state.flush();
    },

    async close() {
      await store.flush();
      releaseLock();
    },

    corruption() {
      const inGlobal = global.corruption();
      if (inGlobal) return inGlobal;
      for (const state of repos.values()) {
        const found = state.corruption();
        if (found) return found;
      }
      return undefined;
    },
  };

  removers.set(store, (key) => {
    const dir = repoDir(dataDir, key);
    // Forget the projection before the bytes: a repository recreated under the same key
    // would otherwise inherit the in-memory records of the one that was deleted.
    repos.delete(key);
    if (!existsSync(dir)) return false;
    rmSync(dir, { recursive: true, force: true });
    return true;
  });

  // Surface a corrupt tail at boot rather than at the first write.
  const corruption = global.corruption();
  if (corruption) {
    if (!options.allowCorruptTail) {
      log.error("store corruption detected", { corruption });
    }
  }

  return store;
}

export type { Collection, RepoStore, RepositoryMeta, Store } from "../types";

export { ConflictError, CorruptStoreError, NotFoundError } from "../jsonl";
export { WriterLockError } from "./writer-lock";
