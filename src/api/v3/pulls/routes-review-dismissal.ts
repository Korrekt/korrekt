import type { Hono } from "hono";

import { pullPayload, reviewPayload } from "../../../webhooks/payloads";
import { approvalStoreFor } from "../../../policy/approval-rules";
import { ConflictError } from "../../../store/jsonl";
import type { ReviewRecord } from "../../../store/types";
import {
  actorFromClaims,
  loadRepo,
  numericId,
  putWithAudit,
  sendJson,
  unprocessable,
  type ApiDeps,
  type ApiEnv,
} from "../helpers";
import { reviewJson } from "./review-json";
import { findPull, pullNumber, readJson } from "./shared";

export function registerReviewDismissalRoutes(api: Hono<ApiEnv>, deps: ApiDeps): void {
  /**
   * Dismiss a review's verdict (0076).
   *
   * GitHub's route and body: a message is required, because the reviewer is told why
   * their hold was lifted. The review is kept with its verdict and the dismissal; a
   * dismissed verdict no longer counts toward a requirement and no longer holds a merge.
   */
  api.put("/repos/:owner/:repo/pulls/:number/reviews/:reviewId/dismissals", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;
    const number = pullNumber(c);
    const reviewId = Number.parseInt(c.req.param("reviewId") ?? "", 10);
    if (!number || !Number.isInteger(reviewId)) return c.json({ message: "Not Found" }, 404);

    const body = (await readJson(c)) ?? {};
    const message = typeof body.message === "string" ? body.message.trim() : "";
    if (!message) {
      return unprocessable(c, "A dismissal needs a message, so the reviewer learns why.");
    }

    const repo = deps.store.repo(loaded.key);
    const pull = await findPull(repo, number);
    if (!pull) return c.json({ message: "Not Found" }, 404);
    const review = (await repo.reviews.list()).find(
      (candidate) => candidate.pullNumber === number && numericId(candidate.id) === reviewId,
    );
    if (!review) return c.json({ message: "Not Found" }, 404);
    if (review.dismissedAt !== undefined) {
      return unprocessable(c, "That review has already been dismissed.");
    }
    if (review.state === "commented") {
      return unprocessable(c, "A comment has no verdict to dismiss.");
    }

    // Where approvals are satisfactions (0030) rather than reviews, a dismissed approval
    // must stop counting. It is withdrawn before the review is marked, because that order
    // fails closed: if this succeeds and the record write does not, the pull is merely
    // blocked again, and the reviewer can approve once more.
    if (review.state === "approved") {
      const approvals = approvalStoreFor(deps);
      if (approvals) {
        try {
          await approvals.deleteSatisfaction(loaded.key, number, review.author.login);
        } catch {
          return c.json(
            { message: "The approval could not be withdrawn; the review was not dismissed." },
            500,
          );
        }
      }
    }

    const actor = actorFromClaims(loaded.claims, deps.publicUrl);
    const dismissed: ReviewRecord = {
      ...review,
      version: review.version + 1,
      dismissedAt: deps.now(),
      dismissedBy: actor,
      dismissalMessage: message,
    };
    try {
      await putWithAudit(c, deps, repo.reviews, dismissed, review.version, {
        action: "review.dismiss",
        claims: loaded.claims,
        scope: loaded.key,
        target: `${loaded.key}#${number}`,
        detail: {
          review: review.state,
          review_id: numericId(review.id),
          reviewer: review.author.login,
        },
      });
    } catch (error) {
      if (error instanceof ConflictError) {
        return c.json({ message: "The review was changed; try again." }, 409);
      }
      throw error;
    }

    deps.webhooks?.emit({
      repo: loaded.key,
      event: "pull_request_review",
      action: "dismissed",
      actor,
      data: {
        pull_request: pullPayload(pull),
        review: reviewPayload(dismissed),
      },
    });
    return sendJson(c, await reviewJson(deps, loaded.key, number, dismissed));
  });
}
