/**
 * The read side of an import (0068): a Forgejo/Gitea/GitHub repository over the
 * GitHub-compatible v1 API.
 *
 * `fetch` is injectable so the importer's tests never reach the network, and the shapes
 * the client answers with are normalised rather than mirrored from either product. The
 * request path lives in `client.ts`, the payload parsers in `parse.ts`, and the
 * repository and organisation reads in `resources.ts`.
 */

export type {
  FetchLike,
  SourceClient,
  SourceCollaborator,
  SourceComment,
  SourceHook,
  SourceIssue,
  SourceLabel,
  SourceMilestone,
  SourceOrganisation,
  SourcePull,
  SourceRelease,
  SourceReleaseAsset,
  SourceRepository,
  SourceReview,
  SourceReviewComment,
  SourceReviewState,
  SourceTeam,
  SourceUser,
} from "./types";
export { createSourceClient, type SourceClientOptions } from "./client";
export { SourceError, apiBaseFrom, gitUrlFrom, repositoryBaseFrom } from "./shared";
