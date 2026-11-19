import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { Bucket, CorruptStoreError } from "./jsonl";
import type {
  Collection,
  CommentRecord,
  CounterRecord,
  IssueRecord,
  LabelRecord,
  MilestoneRecord,
  NotificationRecord,
  ProtectionRecord,
  PullRecord,
  ReleaseRecord,
  RepoStore,
  RepositoryMeta,
  ReviewCommentRecord,
  ReviewRecord,
  RevocationRecord,
  StarRecord,
  Store,
  WatchRecord,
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
function acquireWriterLock(dataDir: string): () => void {
  const file = join(dataDir, "LOCK");

  if (existsSync(file)) {
    const pid = Number(readFileSync(file, "utf8").trim());
    let alive = false;

    if (Number.isInteger(pid) && pid > 0) {
      try {
        process.kill(pid, 0);
        alive = true;
      } catch (failure) {
        // EPERM means the process exists but belongs to someone else.
        alive = (failure as NodeJS.ErrnoException).code === "EPERM";
      }
    }

    if (alive) {
      throw new WriterLockError(
        `${file} belongs to live process ${pid}; Korrekt allows exactly one writer`,
      );
    }

    // A stale lock from a crash. The PID is gone.
    unlinkSync(file);
  }

  writeFileSync(file, `${process.pid}\n`);

  return () => {
    try {
      if (readFileSync(file, "utf8").trim() === String(process.pid)) unlinkSync(file);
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
}

export function createJsonlStore(options: JsonlStoreOptions): Store {
  const dataDir = options.dataDir;
  mkdirSync(dataDir, { recursive: true });

  const releaseLock = options.lock === false ? () => {} : acquireWriterLock(dataDir);

  const bucketOptions = {
    allowCorruptTail: options.allowCorruptTail ?? false,
    threshold: options.snapshotThreshold ?? 2000,
  };

  const global = new Bucket(dataDir, "global-snapshot.json", bucketOptions);
  const repositories = global.add<RepositoryMeta>("repositories", "repositories.jsonl");
  const revocations = global.add<RevocationRecord>("revocations", "revocations.jsonl");
  const notifications = global.add<NotificationRecord>("notifications", "notifications.jsonl");
  global.load();

  const repos = new Map<string, RepoStore>();

  function repo(key: string): RepoStore {
    const existing = repos.get(key);
    if (existing) return existing;

    const dir = repoDir(dataDir, key);
    const bucket = new Bucket(dir, "snapshot.json", bucketOptions);

    const issues = bucket.add<IssueRecord>("issues", "issues.jsonl");
    const comments = bucket.add<CommentRecord>("comments", "comments.jsonl");
    const pulls = bucket.add<PullRecord>("pulls", "pulls.jsonl");
    const reviews = bucket.add<ReviewRecord>("reviews", "reviews.jsonl");
    const reviewComments = bucket.add<ReviewCommentRecord>(
      "reviewComments",
      "review-comments.jsonl",
    );
    const labels = bucket.add<LabelRecord>("labels", "labels.jsonl");
    const milestones = bucket.add<MilestoneRecord>("milestones", "milestones.jsonl");
    const protections = bucket.add<ProtectionRecord>(
      "protections",
      "protections.jsonl",
    );
    const stars = bucket.add<StarRecord>("stars", "stars.jsonl");
    const watches = bucket.add<WatchRecord>("watches", "watches.jsonl");
    const releases = bucket.add<ReleaseRecord>("releases", "releases.jsonl");
    const webhooks = bucket.add<WebhookRecord>("webhooks", "webhooks.jsonl");
    const counters = bucket.add<CounterRecord>("counters", "counters.jsonl");

    bucket.load();

    const state: RepoStore = {
      key,
      issues,
      comments,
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
      counters,

      allocate(kind) {
        const current = counters.get(kind);
        const next = current?.next ?? 1;

        counters.put(
          {
            id: kind,
            next: next + 1,
            version: (current?.version ?? 0) + 1,
          },
          current?.version ?? 0,
        );

        return next;
      },

      assetsDir(releaseId) {
        const dir = join(repoDir(dataDir, key), "assets", releaseId);
        mkdirSync(dir, { recursive: true });
        return dir;
      },

      flush() {
        bucket.flush();
      },

      corruption() {
        return bucket.corruption();
      },
    };

    repos.set(key, state);
    return state;
  }

  const store: Store = {
    repositories,
    revocations,
    notifications,
    repo,

    flush() {
      global.flush();
      for (const state of repos.values()) state.flush();
    },

    close() {
      store.flush();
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

  // Surface a corrupt tail at boot rather than at the first write.
  const corruption = global.corruption();
  if (corruption) {
    if (!options.allowCorruptTail) {
      console.error(`[store] ${corruption}`);
    }
  }

  return store;
}

export type {
  Collection,
  RepoStore,
  RepositoryMeta,
  Store,
} from "./types";

export { ConflictError, CorruptStoreError, NotFoundError } from "./jsonl";
