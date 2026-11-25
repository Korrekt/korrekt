import type {
  CommentRecord,
  IssueRecord,
  PullRecord,
  ReleaseRecord,
  ReviewRecord,
} from "../store/types";

function iso(seconds: number | undefined): string | null {
  return seconds === undefined ? null : new Date(seconds * 1000).toISOString();
}

function person(input: { login: string; name?: string; email?: string }) {
  return {
    login: input.login,
    name: input.name ?? input.login,
    email: input.email ?? null,
  };
}

export function issuePayload(issue: IssueRecord) {
  return {
    id: Number(issue.id),
    number: issue.number,
    title: issue.title,
    body: issue.body,
    state: issue.state,
    locked: issue.locked,
    user: person(issue.author),
    labels: issue.labels,
    assignees: issue.assignees.map((login) => ({ login })),
    comments: issue.commentCount,
    created_at: iso(issue.createdAt),
    updated_at: iso(issue.updatedAt),
    closed_at: iso(issue.closedAt),
  };
}

export function pullPayload(pull: PullRecord) {
  return {
    id: Number(pull.id),
    number: pull.number,
    title: pull.title,
    body: pull.body,
    state: pull.state === "merged" ? "closed" : pull.state,
    locked: false,
    draft: pull.draft,
    merged: pull.state === "merged",
    mergeable: null,
    user: person(pull.author),
    head: { ref: pull.headRef, sha: pull.headSha },
    base: { ref: pull.baseRef, sha: pull.baseSha },
    merged_by: pull.mergedBy ? person(pull.mergedBy) : null,
    merged_at: iso(pull.mergedAt),
    merge_commit_sha: pull.mergeCommit ?? null,
    closed_at: iso(pull.closedAt),
    created_at: iso(pull.createdAt),
    updated_at: iso(pull.updatedAt),
  };
}

export function commentPayload(comment: CommentRecord) {
  return {
    id: Number.parseInt(comment.id.replace(/\D/g, "").slice(0, 12) || "0", 10),
    body: comment.body,
    user: person(comment.author),
    created_at: iso(comment.createdAt),
    updated_at: iso(comment.updatedAt),
  };
}

export function reviewPayload(review: ReviewRecord) {
  return {
    id: Number.parseInt(review.id.replace(/\D/g, "").slice(0, 12) || "0", 10),
    state:
      review.dismissedAt !== undefined
        ? "DISMISSED"
        : review.state === "changes_requested"
          ? "CHANGES_REQUESTED"
          : review.state.toUpperCase(),
    body: review.body,
    user: person(review.author),
    commit_id: review.commitId,
    submitted_at: iso(review.submittedAt),
  };
}

export function releasePayload(release: ReleaseRecord) {
  return {
    id: Number.parseInt(release.id.replace(/\D/g, "").slice(0, 12) || "0", 10),
    tag_name: release.tagName,
    target_commitish: release.target,
    name: release.name,
    body: release.body,
    draft: release.draft,
    prerelease: release.prerelease,
    author: person(release.author),
    created_at: iso(release.createdAt),
    published_at: iso(release.publishedAt),
    assets: release.assets.map((asset) => ({
      id: Number.parseInt(asset.id.replace(/\D/g, "").slice(0, 12) || "0", 10),
      name: asset.name,
      size: asset.size,
      content_type: asset.contentType,
      download_count: asset.downloadCount,
      created_at: iso(asset.createdAt),
    })),
  };
}

/** One commit as a `push` payload spells it; GitHub's shape, not the store's. */
export interface PushCommitPayload {
  id: string;
  message: string;
  timestamp: string | null;
  author: { name: string; email: string; username: string | null };
  committer: { name: string; email: string; username: string | null };
  added: string[];
  removed: string[];
  modified: string[];
  distinct: boolean;
  url: string | null;
}

export interface PushPayloadInput {
  ref: string;
  before: string;
  after: string;
  created: boolean;
  deleted: boolean;
  forced: boolean;
  compare: string;
  /**
   * The commits the ref gained. A client push reports what it knows; a commit Korrekt
   * made reports the head, which is the commit every subscriber acts on.
   */
  commits: PushCommitPayload[];
  /** The head when it is known but the full list is not. Defaults to the last commit. */
  headCommit?: PushCommitPayload | null;
  pusher: { name: string; email: string };
}

/**
 * The `push` event body, shared by a client push (Enroute's `post_receive`) and a commit
 * Korrekt made itself (a merge, a contents write). One builder so the two cannot drift.
 */
export function pushPayload(input: PushPayloadInput) {
  const head =
    input.headCommit ??
    (input.commits.length > 0 ? input.commits[input.commits.length - 1]! : null);
  return {
    ref: input.ref,
    before: input.before,
    after: input.after,
    created: input.created,
    deleted: input.deleted,
    forced: input.forced,
    compare: input.compare,
    commits: input.commits,
    head_commit: head,
    pusher: input.pusher,
  };
}

/** One commit entry of a `push` payload. */
export function pushCommitPayload(input: {
  id: string;
  message: string;
  /** Unix seconds, like every other timestamp in the store. */
  timestamp: number;
  author: { name: string; email: string; login?: string };
  committer?: { name: string; email: string; login?: string };
  added?: string[];
  removed?: string[];
  modified?: string[];
  url?: string;
}): PushCommitPayload {
  const person = (value: { name: string; email: string; login?: string }) => ({
    name: value.name,
    email: value.email,
    username: value.login ?? null,
  });
  return {
    id: input.id,
    message: input.message,
    timestamp: iso(input.timestamp),
    author: person(input.author),
    committer: person(input.committer ?? input.author),
    added: input.added ?? [],
    removed: input.removed ?? [],
    modified: input.modified ?? [],
    distinct: true,
    url: input.url ?? null,
  };
}
