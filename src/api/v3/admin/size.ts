import { readdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";

import { config } from "../../../config";
import { type RepoStore } from "../../../store/types";
import type { ApiDeps } from "../helpers";

/** Size of one file, or zero when nobody has written to that collection yet. */
export function fileBytes(path: string): number {
  try {
    const stat = statSync(path);
    return stat.isFile() ? stat.size : 0;
  } catch {
    return 0;
  }
}

/**
 * Bytes under a directory, counted by walking it and never following a symlink: a link
 * out of the data volume would count bytes that are not this deployment's, and a link
 * back into it would count them twice.
 */
export function treeBytes(dir: string): number {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return 0;
  }

  let total = 0;
  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) total += treeBytes(path);
    else if (entry.isFile()) total += fileBytes(path);
  }
  return total;
}

/**
 * The store's directory. It does not expose the path it was built with, so this is the
 * parent of the one directory it does expose — the same value production passes as
 * `KORREKT_DATA_DIR`, and the only one that stays correct when a test uses a temporary
 * directory.
 */
export function storeDir(deps: ApiDeps): string {
  try {
    return dirname(deps.store.avatarDir());
  } catch {
    return config.dataDir;
  }
}

/** `owner/name` is exactly two safe segments; anything else has no directory to size. */
export function repoFileBytes(dir: string, key: string, file: string): number {
  const segments = key.split("/");
  if (
    segments.length !== 2 ||
    segments.some(
      (segment) => segment === "" || segment === "." || segment === ".." || segment.includes("\\"),
    )
  ) {
    return 0;
  }
  return fileBytes(join(dir, ...segments, file));
}

export interface SizeRow {
  name: string;
  count: number;
  bytes: number;
}

/**
 * One file per collection, so an operator can see which log is growing. The store reads
 * these names from `src/store/store.ts`; a rename there must move here too.
 */
export async function globalRows(deps: ApiDeps, dir: string): Promise<SizeRow[]> {
  const store = deps.store;
  return [
    {
      name: "repositories",
      file: "repositories.jsonl",
      count: (await store.repositories.list()).length,
    },
    {
      name: "revocations",
      file: "revocations.jsonl",
      count: (await store.revocations.list()).length,
    },
    {
      name: "notifications",
      file: "notifications.jsonl",
      count: (await store.notifications.list()).length,
    },
    { name: "users", file: "users.jsonl", count: (await store.users.list()).length },
    { name: "groups", file: "groups.jsonl", count: (await store.groups.list()).length },
    { name: "teams", file: "teams.jsonl", count: (await store.teams.list()).length },
    {
      name: "deviceCodes",
      file: "device-codes.jsonl",
      count: (await store.deviceCodes.list()).length,
    },
    { name: "audit", file: "audit.jsonl", count: (await store.audit.list()).length },
    { name: "outbox", file: "outbox.jsonl", count: (await store.outbox.list()).length },
    { name: "avatars", file: "avatars.jsonl", count: (await store.avatars.list()).length },
    { name: "sessions", file: "sessions.jsonl", count: (await store.sessions.list()).length },
    { name: "follows", file: "follows.jsonl", count: (await store.follows.list()).length },
    {
      name: "groupWebhooks",
      file: "group-webhooks.jsonl",
      count: (await store.groupWebhooks.list()).length,
    },
    {
      name: "groupWebhookDeliveries",
      file: "group-webhook-deliveries.jsonl",
      count: (await store.groupWebhookDeliveries.list()).length,
    },
  ].map(({ name, file, count }) => ({ name, count, bytes: fileBytes(join(dir, file)) }));
}

/** The per-repository buckets `store.repo(key)` holds, aggregated across repositories. */
export const REPO_BUCKETS: Array<{
  name: string;
  file: string;
  count: (repo: RepoStore) => Promise<number>;
}> = [
  {
    name: "issues",
    file: "issues.jsonl",
    count: async (repo) => (await repo.issues.list()).length,
  },
  {
    name: "comments",
    file: "comments.jsonl",
    count: async (repo) => (await repo.comments.list()).length,
  },
  { name: "pulls", file: "pulls.jsonl", count: async (repo) => (await repo.pulls.list()).length },
  {
    name: "reviews",
    file: "reviews.jsonl",
    count: async (repo) => (await repo.reviews.list()).length,
  },
  {
    name: "reviewComments",
    file: "review-comments.jsonl",
    count: async (repo) => (await repo.reviewComments.list()).length,
  },
  {
    name: "labels",
    file: "labels.jsonl",
    count: async (repo) => (await repo.labels.list()).length,
  },
  {
    name: "milestones",
    file: "milestones.jsonl",
    count: async (repo) => (await repo.milestones.list()).length,
  },
  {
    name: "protections",
    file: "protections.jsonl",
    count: async (repo) => (await repo.protections.list()).length,
  },
  { name: "stars", file: "stars.jsonl", count: async (repo) => (await repo.stars.list()).length },
  {
    name: "watches",
    file: "watches.jsonl",
    count: async (repo) => (await repo.watches.list()).length,
  },
  {
    name: "releases",
    file: "releases.jsonl",
    count: async (repo) => (await repo.releases.list()).length,
  },
  {
    name: "webhooks",
    file: "webhooks.jsonl",
    count: async (repo) => (await repo.webhooks.list()).length,
  },
  {
    name: "webhookDeliveries",
    file: "webhook-deliveries.jsonl",
    count: async (repo) => (await repo.webhookDeliveries.list()).length,
  },
  {
    name: "mergeQueue",
    file: "merge-queue.jsonl",
    count: async (repo) => (await repo.mergeQueue.list()).length,
  },
  {
    name: "checkRuns",
    file: "check-runs.jsonl",
    count: async (repo) => (await repo.checkRuns.list()).length,
  },
  {
    name: "statuses",
    file: "statuses.jsonl",
    count: async (repo) => (await repo.statuses.list()).length,
  },
  { name: "runs", file: "runs.jsonl", count: async (repo) => (await repo.runs.list()).length },
  { name: "jobs", file: "jobs.jsonl", count: async (repo) => (await repo.jobs.list()).length },
  {
    name: "artifacts",
    file: "artifacts.jsonl",
    count: async (repo) => (await repo.artifacts.list()).length,
  },
  {
    name: "counters",
    file: "counters.jsonl",
    count: async (repo) => (await repo.counters.list()).length,
  },
];

export async function repoRows(dir: string, repos: RepoStore[]): Promise<SizeRow[]> {
  return Promise.all(
    REPO_BUCKETS.map(async (bucket) => {
      const counts = await Promise.all(repos.map((repo) => bucket.count(repo)));
      return {
        name: `repository.${bucket.name}`,
        count: counts.reduce((total, count) => total + count, 0),
        bytes: repos.reduce((total, repo) => total + repoFileBytes(dir, repo.key, bucket.file), 0),
      };
    }),
  );
}

/** Every repository the store knows, opened for reading. One that cannot be opened is
 * skipped rather than failing the whole report over a bad key. */
export async function repoStores(deps: ApiDeps): Promise<RepoStore[]> {
  const stores: RepoStore[] = [];
  for (const meta of await deps.store.repositories.list()) {
    try {
      stores.push(deps.store.repo(meta.key));
    } catch {
      // A key that is not a safe path cannot have a directory.
    }
  }
  return stores;
}
