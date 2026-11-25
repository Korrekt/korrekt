/**
 * The normalised shapes a source answers with (0068). Forgejo and GitHub disagree about a
 * few names (`REQUEST_CHANGES`/`CHANGES_REQUESTED`, a comment list versus a count) and the
 * importer should not have to care, so the client translates into these.
 */

import type { Visibility } from "../../store/types";

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

export interface SourceRepository {
  fullName: string;
  owner: string;
  name: string;
  description: string;
  homepage: string;
  topics: string[];
  private: boolean;
  /** GitHub's own ladder; absent on a source old enough to send only `private`. */
  visibility?: Visibility;
  archived: boolean;
  defaultBranch: string;
  createdAt?: number;
  updatedAt?: number;
}

export interface SourceLabel {
  id: string;
  name: string;
  color: string;
  description: string;
}

export interface SourceMilestone {
  id: string;
  number: number;
  title: string;
  description: string;
  state: "open" | "closed";
  dueOn?: number;
  createdAt?: number;
  updatedAt?: number;
  creator?: SourceUser;
}

export interface SourceUser {
  login: string;
}

/** The organisation that owns the source repository, when the owner is one (0068). */
export interface SourceOrganisation {
  key: string;
  name: string;
  description: string;
  members: string[];
  /** Owners, where the product exposes them; Forgejo does not, so this may be empty. */
  admins: string[];
}

export interface SourceTeam {
  id: string;
  slug: string;
  name: string;
  description: string;
  members: string[];
  maintainers: string[];
  /** Only teams that can use this repository are imported: a grant here is per repository. */
  permission: "read" | "write" | "admin";
}

export interface SourceCollaborator {
  login: string;
  permission: "read" | "write" | "admin";
}

export interface SourceHook {
  id: string;
  url: string;
  events: string[];
  active: boolean;
}

export interface SourceIssue {
  id: string;
  number: number;
  title: string;
  body: string;
  state: "open" | "closed";
  createdAt?: number;
  updatedAt?: number;
  closedAt?: number;
  author?: SourceUser;
  labels: string[];
  /** The source milestone number, which is what an issue references. */
  milestone?: number;
  assignees: SourceUser[];
}

export interface SourceComment {
  id: string;
  body: string;
  createdAt?: number;
  updatedAt?: number;
  author?: SourceUser;
}

export interface SourcePull extends SourceIssue {
  draft: boolean;
  headRef: string;
  headSha: string;
  headRepo?: string;
  baseRef: string;
  baseSha: string;
  merged: boolean;
  mergedAt?: number;
  mergedBy?: SourceUser;
  mergeCommit?: string;
  requestedReviewers: SourceUser[];
}

export type SourceReviewState = "approved" | "changes_requested" | "commented";

export interface SourceReview {
  id: string;
  state: SourceReviewState;
  body: string;
  /** The commit the review saw. Absent means the source did not say; never guessed. */
  commitId?: string;
  submittedAt?: number;
  author?: SourceUser;
}

export interface SourceReviewComment {
  id: string;
  body: string;
  path: string;
  line?: number;
  side?: "LEFT" | "RIGHT";
  createdAt?: number;
  inReplyToId?: string;
  reviewId?: string;
  author?: SourceUser;
}

export interface SourceReleaseAsset {
  id: string;
  name: string;
  /** The source's own byte count. A cross-check only; the file is measured after download. */
  size?: number;
  contentType?: string;
  /**
   * Where the bytes are served. Both products call it `browser_download_url`; a payload
   * that does not name one leaves the asset undownloadable, which is reported per asset.
   */
  downloadUrl?: string;
  createdAt?: number;
  downloadCount?: number;
}

export interface SourceRelease {
  id: string;
  tagName: string;
  /** The source's display name; may be empty, in which case the tag is the name. */
  name: string;
  body: string;
  /** A branch name or commit; `target_commitish` in both products. */
  targetCommitish: string;
  draft: boolean;
  prerelease: boolean;
  createdAt?: number;
  publishedAt?: number;
  updatedAt?: number;
  author?: SourceUser;
  assets: SourceReleaseAsset[];
}

export interface SourceClient {
  readonly apiBase: string;
  repository(): Promise<SourceRepository>;
  labels(): Promise<SourceLabel[]>;
  milestones(): Promise<SourceMilestone[]>;
  issues(): Promise<SourceIssue[]>;
  pulls(): Promise<SourcePull[]>;
  comments(number: number): Promise<SourceComment[]>;
  reviews(number: number): Promise<SourceReview[]>;
  /**
   * Review comments for one pull. The `reviewIds` are the fallback path: Forgejo exposes
   * comments per review, GitHub per pull, and the client tries the pull-wide route first.
   */
  reviewComments(number: number, reviewIds: (string | number)[]): Promise<SourceReviewComment[]>;
  releases(): Promise<SourceRelease[]>;
  /**
   * Writes one asset's bytes to `path` and returns their measured size.
   *
   * The caller passes the same destination the release API serves from, so an interrupted
   * download can be resumed by finding the file rather than fetching it again. The write
   * is to a sibling `.part` file and renamed into place, so a half-written file is never
   * mistaken for a complete one.
   */
  downloadAsset(
    asset: SourceReleaseAsset,
    path: string,
  ): Promise<{ size: number; contentType: string }>;
  /** The owner as an organisation, or undefined when the owner is a person. */
  organisation(): Promise<SourceOrganisation | undefined>;
  /** Teams of that organisation that can use this repository, with their members. */
  teams(): Promise<SourceTeam[]>;
  collaborators(): Promise<SourceCollaborator[]>;
  hooks(): Promise<SourceHook[]>;
}
