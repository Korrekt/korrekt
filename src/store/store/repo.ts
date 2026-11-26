import { mkdirSync } from "node:fs";
import { join } from "node:path";

import { Bucket } from "../jsonl";
import type { ObjectStore } from "../objects";
import type {
  ArtifactRecord,
  CheckRunRecord,
  CommentRecord,
  CounterRecord,
  DependencyRecord,
  IssueParentRecord,
  IssueRecord,
  JobRecord,
  LabelRecord,
  MergeQueueRecord,
  MilestoneRecord,
  ProjectCardRecord,
  ProjectRecord,
  ProtectionRecord,
  PullRecord,
  ReactionRecord,
  ReleaseRecord,
  RepoStore,
  ReviewCommentRecord,
  ReviewRecord,
  RunRecord,
  StarRecord,
  StatusRecord,
  WatchRecord,
  WebhookDeliveryRecord,
  WebhookRecord,
} from "../types";
import { repoDir } from "./paths";

/**
 * Builds one repository's bucket on demand. Path derivation, key validation and the
 * in-memory cache live here so `createJsonlStore` only wires the deployment-wide half.
 */
export function createRepoFactory(input: {
  dataDir: string;
  objects: ObjectStore;
  repos: Map<string, RepoStore>;
  bucketOptions: { allowCorruptTail: boolean; threshold: number };
}): (key: string) => RepoStore {
  const { dataDir, objects, repos, bucketOptions } = input;

  return function repo(key: string): RepoStore {
    const existing = repos.get(key);
    if (existing) return existing;

    const dir = repoDir(dataDir, key);
    const bucket = new Bucket(dir, "snapshot.json", bucketOptions);

    const issues = bucket.add<IssueRecord>("issues", "issues.jsonl");
    const comments = bucket.add<CommentRecord>("comments", "comments.jsonl");
    const reactions = bucket.add<ReactionRecord>("reactions", "reactions.jsonl");
    const dependencies = bucket.add<DependencyRecord>("dependencies", "dependencies.jsonl");
    const issueParents = bucket.add<IssueParentRecord>("issueParents", "issue-parents.jsonl");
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
      issueParents,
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
  };
}
