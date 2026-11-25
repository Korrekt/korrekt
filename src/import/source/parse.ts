/**
 * One raw payload at a time: a product's JSON in, a normalised record out.
 *
 * Every parser treats "the shape is not what this version expects" as "this record did not
 * arrive", which the caller reports, rather than failing the whole import (0068).
 */

import {
  type SourceComment,
  type SourceIssue,
  type SourceLabel,
  type SourceMilestone,
  type SourcePull,
  type SourceRelease,
  type SourceReleaseAsset,
  type SourceRepository,
  type SourceReview,
  type SourceReviewComment,
  type SourceReviewState,
} from "./types";
import { isVisibility } from "../../store/types";
import { count, labelNames, milestoneNumber, object, text, time, user, users } from "./shared";

export function parseRepository(raw: Record<string, unknown>): SourceRepository {
  const owner = object(raw.owner);
  const name = text(raw.name);
  const login = text(owner?.login);
  // Some proxies omit full_name; it is derivable from the two fields, and deriving it is
  // safer than sending the fetch to "/owner/name.git" with an empty segment.
  const fullName = text(raw.full_name) || (login && name ? `${login}/${name}` : "");
  const [ownerName, pathName] = fullName.split("/");
  return {
    fullName,
    owner: login || ownerName || "",
    name: name || pathName || "",
    description: text(raw.description),
    homepage: text(raw.homepage),
    topics: Array.isArray(raw.topics)
      ? raw.topics.filter((topic): topic is string => typeof topic === "string")
      : [],
    private: raw.private === true,
    ...(isVisibility(raw.visibility) ? { visibility: raw.visibility } : {}),
    archived: raw.archived === true,
    defaultBranch: text(raw.default_branch) || "main",
    ...(time(raw.created_at) !== undefined ? { createdAt: time(raw.created_at) } : {}),
    ...(time(raw.updated_at) !== undefined ? { updatedAt: time(raw.updated_at) } : {}),
  };
}

export function parseLabel(raw: Record<string, unknown>): SourceLabel | undefined {
  const name = text(raw.name);
  if (!name) return undefined;
  return {
    id: count(raw.id) !== undefined ? String(raw.id) : name,
    name,
    color: text(raw.color),
    description: text(raw.description),
  };
}

export function parseMilestone(raw: Record<string, unknown>): SourceMilestone | undefined {
  const number = count(raw.number);
  const title = text(raw.title);
  if (number === undefined || !title) return undefined;
  const creator = user(raw.creator) ?? user(raw.user);
  return {
    id: count(raw.id) !== undefined ? String(raw.id) : String(number),
    number,
    title,
    description: text(raw.description),
    state: raw.state === "closed" ? "closed" : "open",
    ...(time(raw.due_on) !== undefined ? { dueOn: time(raw.due_on) } : {}),
    ...(time(raw.created_at) !== undefined ? { createdAt: time(raw.created_at) } : {}),
    ...(time(raw.updated_at) !== undefined ? { updatedAt: time(raw.updated_at) } : {}),
    ...(creator ? { creator } : {}),
  };
}

export function parseIssue(raw: Record<string, unknown>): SourceIssue | undefined {
  const number = count(raw.number);
  const title = text(raw.title);
  if (number === undefined || !title) return undefined;
  const author = user(raw.user);
  const assignees = users(raw.assignees);
  const milestone = milestoneNumber(raw.milestone);
  return {
    id: count(raw.id) !== undefined ? String(raw.id) : String(number),
    number,
    title,
    body: text(raw.body),
    state: raw.state === "closed" ? "closed" : "open",
    ...(time(raw.created_at) !== undefined ? { createdAt: time(raw.created_at) } : {}),
    ...(time(raw.updated_at) !== undefined ? { updatedAt: time(raw.updated_at) } : {}),
    ...(time(raw.closed_at) !== undefined ? { closedAt: time(raw.closed_at) } : {}),
    ...(author ? { author } : {}),
    labels: labelNames(raw.labels),
    ...(milestone !== undefined ? { milestone } : {}),
    // Forgejo and GitHub both have `assignees`, but older payloads carry a single
    // `assignee`; accepting either keeps a repository written years ago importable.
    assignees: assignees.length > 0 ? assignees : users([raw.assignee]),
  };
}

export function parsePull(raw: Record<string, unknown>): SourcePull | undefined {
  const issue = parseIssue(raw);
  if (!issue) return undefined;
  const head = object(raw.head);
  const base = object(raw.base);
  const headRepo = object(head?.repo);
  const mergedAt = time(raw.merged_at);
  const mergedBy = user(raw.merged_by);
  const mergeCommit = text(raw.merge_commit_sha);
  return {
    ...issue,
    draft: raw.draft === true,
    headRef: text(head?.ref),
    headSha: text(head?.sha),
    ...(text(headRepo?.full_name) ? { headRepo: text(headRepo?.full_name) } : {}),
    baseRef: text(base?.ref),
    baseSha: text(base?.sha),
    merged: mergedAt !== undefined || raw.merged === true,
    ...(mergedAt !== undefined ? { mergedAt } : {}),
    ...(mergedBy ? { mergedBy } : {}),
    ...(mergeCommit ? { mergeCommit } : {}),
    requestedReviewers: users(raw.requested_reviewers),
  };
}

export function parseComment(raw: Record<string, unknown>): SourceComment | undefined {
  const id = count(raw.id);
  if (id === undefined) return undefined;
  const author = user(raw.user);
  const createdAt = time(raw.created_at);
  const updatedAt = time(raw.updated_at);
  return {
    id: String(id),
    body: text(raw.body),
    ...(createdAt !== undefined ? { createdAt } : {}),
    ...(updatedAt !== undefined ? { updatedAt } : {}),
    ...(author ? { author } : {}),
  };
}

export function reviewState(value: unknown): SourceReviewState | undefined {
  switch (value) {
    case "APPROVED":
      return "approved";
    case "CHANGES_REQUESTED":
    case "REQUEST_CHANGES":
      return "changes_requested";
    case "COMMENT":
    case "COMMENTED":
      return "commented";
    default:
      // PENDING has not been submitted and DISMISSED no longer stands; neither is a
      // review Korrekt could show without inventing a state for it.
      return undefined;
  }
}

export function parseReview(raw: Record<string, unknown>): SourceReview | undefined {
  const id = count(raw.id);
  const state = reviewState(raw.state);
  if (id === undefined || state === undefined) return undefined;
  const author = user(raw.user);
  const commitId = text(raw.commit_id);
  const submittedAt = time(raw.submitted_at);
  return {
    id: String(id),
    state,
    body: text(raw.body),
    ...(commitId ? { commitId } : {}),
    ...(submittedAt !== undefined ? { submittedAt } : {}),
    ...(author ? { author } : {}),
  };
}

export function parseReviewComment(raw: Record<string, unknown>): SourceReviewComment | undefined {
  const id = count(raw.id);
  const path = text(raw.path);
  if (id === undefined || path === "") return undefined;
  const line = count(raw.line) ?? count(raw.original_line);
  const side = raw.side === "LEFT" || raw.side === "RIGHT" ? raw.side : undefined;
  const createdAt = time(raw.created_at);
  const inReplyTo = count(raw.in_reply_to_id);
  const reviewId = count(raw.pull_request_review_id);
  const author = user(raw.user);
  return {
    id: String(id),
    body: text(raw.body),
    path,
    ...(line !== undefined ? { line } : {}),
    ...(side ? { side } : {}),
    ...(createdAt !== undefined ? { createdAt } : {}),
    ...(inReplyTo !== undefined ? { inReplyToId: String(inReplyTo) } : {}),
    ...(reviewId !== undefined ? { reviewId: String(reviewId) } : {}),
    ...(author ? { author } : {}),
  };
}

export function parseReleaseAsset(raw: Record<string, unknown>): SourceReleaseAsset | undefined {
  const id = count(raw.id);
  const name = text(raw.name);
  if (id === undefined || name === "") return undefined;
  const size = count(raw.size);
  const createdAt = time(raw.created_at);
  const downloadCount = count(raw.download_count);
  const downloadUrl = text(raw.browser_download_url) || text(raw.download_url);
  return {
    id: String(id),
    name,
    ...(size !== undefined ? { size } : {}),
    ...(text(raw.content_type) || text(raw.contentType)
      ? { contentType: text(raw.content_type) || text(raw.contentType) }
      : {}),
    ...(downloadUrl ? { downloadUrl } : {}),
    ...(createdAt !== undefined ? { createdAt } : {}),
    ...(downloadCount !== undefined ? { downloadCount } : {}),
  };
}

/**
 * A release as both products serialise it.
 *
 * `assets` is absent when the payload did not carry the list rather than empty; the client
 * then asks the per-release asset route, which is Forgejo's documented shape and GitHub's
 * `assets_url`. Treating "absent" as "none" would silently drop every asset on a source
 * that only lists them there.
 */
export function parseRelease(
  raw: Record<string, unknown>,
): (Omit<SourceRelease, "assets"> & { assets?: SourceReleaseAsset[] }) | undefined {
  const id = count(raw.id);
  const tagName = text(raw.tag_name);
  if (id === undefined || tagName === "") return undefined;
  const createdAt = time(raw.created_at);
  const publishedAt = time(raw.published_at);
  const updatedAt = time(raw.updated_at);
  const author = user(raw.author) ?? user(raw.user);
  const assets = Array.isArray(raw.assets)
    ? raw.assets
        .map((value) => object(value))
        .filter((value): value is Record<string, unknown> => value !== undefined)
        .map(parseReleaseAsset)
        .filter((value): value is SourceReleaseAsset => value !== undefined)
    : undefined;
  return {
    id: String(id),
    tagName,
    name: text(raw.name),
    body: text(raw.body),
    targetCommitish: text(raw.target_commitish),
    draft: raw.draft === true,
    prerelease: raw.prerelease === true,
    ...(createdAt !== undefined ? { createdAt } : {}),
    ...(publishedAt !== undefined ? { publishedAt } : {}),
    ...(updatedAt !== undefined ? { updatedAt } : {}),
    ...(author ? { author } : {}),
    ...(assets ? { assets } : {}),
  };
}

/** GitHub's five role names and Forgejo's three, on the way to the three this forge has. */
export function sourcePermission(value: unknown): "read" | "write" | "admin" {
  if (value === "admin") return "admin";
  if (value === "push" || value === "write" || value === "maintain") return "write";
  return "read";
}
