import type { Hono } from "hono";

import type { ApiDeps, ApiEnv } from "../helpers";
import { registerPullCommentRoutes } from "./routes-comments";
import { registerPullCreateRoutes } from "./routes-create";
import { registerPullDiffRoutes } from "./routes-diff";
import { registerPullListRoutes } from "./routes-list";
import { registerPullMergeRoutes } from "./routes-merge";
import { registerPullReadRoutes } from "./routes-pull";
import { registerReviewDismissalRoutes } from "./routes-review-dismissal";
import { registerReviewRequestRoutes } from "./routes-review-request";
import { registerReviewSubmitRoutes } from "./routes-review-submit";
import { registerPullSuggestionRoutes } from "./routes-suggestions";
import { registerReviewListRoutes } from "./routes-reviews";

export type { PullHead, PullHeadOutcome } from "./head";
export { pullCreationRefusal, resolvePullHead } from "./head";
export type { MergeabilityReason, MergeabilityStatus, ReviewDecision } from "./gate";
export { mergeability } from "./gate";
export { closeLinkedIssues } from "./linked-issues";
export type { MergeOutcome, MergeRequestOptions } from "./merge";
export { mergePullRequest } from "./merge";
export type { PullListQuery } from "./list";
export { pullListQuery, selectPulls } from "./list";
export type {
  ReviewCommentInput,
  ReviewState,
  SubmitReviewInput,
  SubmitReviewOutcome,
} from "./submit-review";
export { submitPullReview } from "./submit-review";

/**
 * Pull requests, their reviews and their comments.
 *
 * Registration order is the order the routes were declared in; `requested_reviewers`
 * sits between the review list and the review submission, as it always has.
 */
export function registerPullRoutes(api: Hono<ApiEnv>, deps: ApiDeps): void {
  registerPullListRoutes(api, deps);
  registerPullCreateRoutes(api, deps);
  registerPullReadRoutes(api, deps);
  registerPullDiffRoutes(api, deps);
  registerPullMergeRoutes(api, deps);
  registerReviewListRoutes(api, deps);
  registerReviewRequestRoutes(api, deps);
  registerReviewSubmitRoutes(api, deps);
  registerReviewDismissalRoutes(api, deps);
  registerPullCommentRoutes(api, deps);
  registerPullSuggestionRoutes(api, deps);
}
