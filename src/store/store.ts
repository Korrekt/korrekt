import { existsSync, mkdirSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { Bucket, CorruptStoreError } from "./jsonl";
import { DiskObjectStore, type ObjectStore } from "./objects";
import { log } from "../lib/logger";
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
  WebhookRecord,
} from "./types";

export class WriterLockError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WriterLockError";
  }
}

/**
 * One process, one writer (D7). A second process would interleave appends and
 * corrupt the projection, so refuse to start rather than discover it later.
 */
function processStart(pid: number): string | undefined {
  // Linux exposes the start time as field 22 of /proc/<pid>/stat. A PID is
  // reused across container restarts, so the PID alone is not a liveness
  // proof; the pair is.
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    const close = stat.lastIndexOf(")");
    if (close === -1) return undefined;
    return stat.slice(close + 2).split(" ")[19];
  } catch {
    return undefined;
  }
}

function acquireWriterLock(dataDir: string): () => void {
  const file = join(dataDir, "LOCK");
  const start = processStart(process.pid) ?? "unknown";
  const identity = `${process.pid}:${start}`;

  if (existsSync(file)) {
    const existing = readFileSync(file, "utf8").trim();
    const [rawPid, rawStart] = existing.split(":");
    const pid = Number(rawPid);
    let alive = false;

    if (Number.isInteger(pid) && pid > 0) {
      try {
        process.kill(pid, 0);
        alive = processStart(pid) === rawStart;
      } catch (failure) {
        // EPERM means the process exists but belongs to someone else.
        alive =
          (failure as NodeJS.ErrnoException).code === "EPERM"
            ? processStart(pid) === rawStart
            : false;
      }
    }

    if (alive) {
      throw new WriterLockError(
        `${file} belongs to live process ${existing}; Korrekt allows exactly one writer`,
      );
    }

    // A stale lock from a crash or a previous container. The identity is gone.
    unlinkSync(file);
  }

  writeFileSync(file, `${identity}\n`);

  return () => {
    try {
      if (readFileSync(file, "utf8").trim() === identity) unlinkSync(file);
    } catch {
      // Already gone. Nothing to do.
    }
  };
}

function repoDir(dataDir: string, key: string): string {
  const segments = key.split("/");

  if (
    segments.length === 0 ||
    segments.some(
      (segment) =>
        segment === "" ||
        segment === "." ||
        segment === ".." ||
        segment.includes("\\") ||
        segment.includes("/"),
    )
  ) {
    throw new Error(`repository key is not a safe path: ${JSON.stringify(key)}`);
  }

  return join(dataDir, ...segments);
}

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
  global.load();

  const repos = new Map<string, RepoStore>();

  function repo(key: string): RepoStore {
    const existing = repos.get(key);
    if (existing) return existing;

    const dir = repoDir(dataDir, key);
    const bucket = new Bucket(dir, "snapshot.json", bucketOptions);

    const issues = bucket.add<IssueRecord>("issues", "issues.jsonl");
    const comments = bucket.add<CommentRecord>("comments", "comments.jsonl");
    const reactions = bucket.add<ReactionRecord>("reactions", "reactions.jsonl");
    const dependencies = bucket.add<DependencyRecord>("dependencies", "dependencies.jsonl");
    const projects = bucket.add<ProjectRecord>("projects", "projects.jsonl");
    const projectCards = bucket.add<ProjectCardRecord>("projectCards", "project-cards.jsonl");
    const pulls = bucket.add<PullRecord>("pulls", "pulls.jsonl");
    const reviews = bucket.add<ReviewRecord>("reviews", "reviews.jsonl");
    const reviewComments = bucket.add<ReviewCommentRecord>(
      "reviewComments",
      "review-comments.jsonl",
    );
    const labels = bucket.add<LabelRecord>("labels", "labels.jsonl");
    const milestones = bucket.add<MilestoneRecord>("milestones", "milestones.jsonl");
    const protections = bucket.add<ProtectionRecord>("protections", "protections.jsonl");
    const stars = bucket.add<StarRecord>("stars", "stars.jsonl");
    const watches = bucket.add<WatchRecord>("watches", "watches.jsonl");
    const releases = bucket.add<ReleaseRecord>("releases", "releases.jsonl");
    const webhooks = bucket.add<WebhookRecord>("webhooks", "webhooks.jsonl");
    const webhookDeliveries = bucket.add<WebhookDeliveryRecord>(
      "webhookDeliveries",
      "webhook-deliveries.jsonl",
    );
    const mergeQueue = bucket.add<MergeQueueRecord>("mergeQueue", "merge-queue.jsonl");
    const checkRuns = bucket.add<CheckRunRecord>("checkRuns", "check-runs.jsonl");
    const statuses = bucket.add<StatusRecord>("statuses", "statuses.jsonl");
    const runs = bucket.add<RunRecord>("runs", "runs.jsonl");
    const jobs = bucket.add<JobRecord>("jobs", "jobs.jsonl");
    const artifacts = bucket.add<ArtifactRecord>("artifacts", "artifacts.jsonl");
    const counters = bucket.add<CounterRecord>("counters", "counters.jsonl");

    bucket.load();

    const state: RepoStore = {
      key,
      objects,
      issues,
      comments,
      reactions,
      dependencies,
      projects,
      projectCards,
      pulls,
      reviews,
      reviewComments,
      labels,
      milestones,
      protections,
      stars,
      watches,
      releases,
      webhooks,
      webhookDeliveries,
      mergeQueue,
      checkRuns,
      statuses,
      runs,
      jobs,
      artifacts,
      counters,

      async allocate(kind): Promise<number> {
        // Issues and pull requests share one sequence, as GitHub's do: a client holds a
        // number and expects `/issues/N` and `/pulls/N` to be the same object's two views.
        // Separate counters let the same number exist twice, and a lookup cannot tell them
        // apart (the issue bucket wins), so a label write could land on the wrong record.
        const id = kind === "pull" ? "issue" : kind;
        const current = await counters.get(id);
        const next = current?.next ?? 1;

        await counters.put(
          {
            id,
            next: next + 1,
            version: (current?.version ?? 0) + 1,
          },
          current?.version ?? 0,
        );

        return next;
      },

      runDir(runId) {
        const dir = join(repoDir(dataDir, key), "runs", runId);
        mkdirSync(dir, { recursive: true });
        return dir;
      },

      assetsDir(releaseId) {
        const dir = join(repoDir(dataDir, key), "assets", releaseId);
        mkdirSync(dir, { recursive: true });
        return dir;
      },

      async flush() {
        await bucket.flush();
      },

      corruption() {
        return bucket.corruption();
      },
    };

    repos.set(key, state);
    return state;
  }

  const store: Store = {
    objects,
    repositories,
    revocations,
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

export type { Collection, RepoStore, RepositoryMeta, Store } from "./types";

export { ConflictError, CorruptStoreError, NotFoundError } from "./jsonl";
