import type { Hono } from "hono";

import { notifyMentions } from "../../../policy/mentions";
import { notify } from "../../../policy/notifications";
import { pullPayload, reviewPayload } from "../../../webhooks/payloads";
import { approvalStoreFor } from "../../../policy/approval-rules";
import type { ReviewCommentRecord, ReviewRecord } from "../../../store/types";
import {
  actorFromClaims,
  auditRequest,
  htmlUrl,
  loadRepo,
  sendJson,
  unprocessable,
  type ApiDeps,
  type ApiEnv,
} from "../helpers";
import { reviewCapacity } from "./review-capacity";
import { reviewJson } from "./review-json";
import { findPull, pullNumber, readJson } from "./shared";

export function registerReviewSubmitRoutes(api: Hono<ApiEnv>, deps: ApiDeps): void {
  api.post("/repos/:owner/:repo/pulls/:number/reviews", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;
    const number = pullNumber(c);
    if (!number) return c.json({ message: "Not Found" }, 404);
    const body = await readJson(c);
    if (!body || typeof body.event !== "string") {
      return unprocessable(c, "event is required.");
    }

    const repo = deps.store.repo(loaded.key);
    const pull = await findPull(repo, number);
    if (!pull) return c.json({ message: "Not Found" }, 404);

    const state =
      body.event === "APPROVE"
        ? "approved"
        : body.event === "REQUEST_CHANGES"
          ? "changes_requested"
          : "commented";
    const actor = actorFromClaims(loaded.claims, deps.publicUrl);
    const now = deps.now();

    const approvalStore = approvalStoreFor(deps);
    const requested =
      typeof body.capacity === "string"
        ? body.capacity
        : typeof body.approving_as === "string"
          ? body.approving_as
          : undefined;
    let capacity: string | undefined;
    let ruleId: string | undefined;
    if (state === "approved") {
      const chosen = await reviewCapacity(deps, loaded.key, pull, actor.login, requested);
      if (!chosen.ok) return unprocessable(c, chosen.message);
      capacity = chosen.capacity;
      ruleId = chosen.ruleId;
    } else if (approvalStore) {
      // A later review withdraws the earlier capacity: one per person per pull.
      await approvalStore.deleteSatisfaction(loaded.key, number, actor.login);
    }

    const review: ReviewRecord = {
      id: crypto.randomUUID(),
      version: 1,
      pullNumber: number,
      author: actor,
      state,
      body: typeof body.body === "string" ? body.body : "",
      commitId: pull.headSha,
      submittedAt: now,
      ...(capacity ? { capacity } : {}),
    };
    await repo.reviews.put(review, 0);

    if (state === "approved" && approvalStore && capacity) {
      await approvalStore.putSatisfaction({
        scope: loaded.key,
        pullNumber: number,
        ...(ruleId ? { ruleId } : {}),
        approver: actor.login,
        capacity,
        headSha: pull.headSha,
        satisfiedAt: now,
      });
    }

    // A review answers the request: the reviewer leaves the waiting list, and so does a
    // team the reviewer belongs to.
    const waiting = (pull.requestedReviewers ?? []).filter((login) => login !== actor.login);
    const waitingTeams: string[] = [];
    for (const id of pull.requestedTeams ?? []) {
      const team = await deps.store.teams.get(id);
      if (!team?.members.includes(actor.login)) waitingTeams.push(id);
    }
    if (
      waiting.length !== (pull.requestedReviewers ?? []).length ||
      waitingTeams.length !== (pull.requestedTeams ?? []).length
    ) {
      await repo.pulls.put(
        {
          ...pull,
          requestedReviewers: waiting,
          requestedTeams: waitingTeams,
          version: pull.version + 1,
          updatedAt: now,
        },
        pull.version,
      );
    }

    const commentBodies: string[] = [];
    if (Array.isArray(body.comments)) {
      for (const comment of body.comments) {
        if (typeof comment !== "object" || comment === null) continue;
        const record = comment as Record<string, unknown>;
        if (typeof record.body !== "string" || typeof record.path !== "string") continue;
        commentBodies.push(record.body);
        const reviewComment: ReviewCommentRecord = {
          id: crypto.randomUUID(),
          version: 1,
          pullNumber: number,
          reviewId: review.id,
          author: actor,
          path: record.path,
          ...(typeof record.line === "number" ? { line: record.line } : {}),
          ...(record.side === "LEFT" || record.side === "RIGHT" ? { side: record.side } : {}),
          // A comment submitted with the review may name a range (0101), the same way one
          // posted on its own does; a review is a shape the API accepts, not a second kind.
          ...(typeof record.start_line === "number" ? { startLine: record.start_line } : {}),
          ...(record.start_side === "LEFT" || record.start_side === "RIGHT"
            ? { startSide: record.start_side }
            : {}),
          body: record.body,
          createdAt: now,
        };
        await repo.reviewComments.put(reviewComment, 0);
      }
    }

    await notify(deps, {
      logins: [pull.author.login],
      actor: actor.login,
      repo: loaded.key,
      subjectType: "pull",
      subjectNumber: number,
      // A review that landed is a comment on the pull, not a request for one: the row used
      // to read "requested your review on" to the person who just got reviewed (0022).
      reason: "comment",
      title: pull.title,
      url: htmlUrl(deps, `/${loaded.key}/pull/${number}`),
    });

    // The review's words and each inline comment name people the same way a comment does
    // (0105). One notification per person, because the subjects are one review.
    const reviewText = [String(body.body ?? ""), ...commentBodies]
      .filter((text) => text.trim() !== "")
      .join("\n\n");
    if (reviewText.trim() !== "") {
      await notifyMentions(deps, {
        text: reviewText,
        actor: actor.login,
        repo: loaded.key,
        subjectType: "pull",
        subjectNumber: number,
        title: pull.title,
        url: htmlUrl(deps, `/${loaded.key}/pulls?selected=${number}`),
      });
    }

    deps.webhooks?.emit({
      repo: loaded.key,
      event: "pull_request_review",
      action: "submitted",
      actor,
      data: {
        pull_request: pullPayload(pull),
        review: reviewPayload(review),
      },
    });
    await auditRequest(c, deps, {
      action: "review.submit",
      claims: loaded.claims,
      scope: loaded.key,
      target: `${loaded.key}#${number}`,
      detail: { review: state, commit_id: pull.headSha },
    });
    return sendJson(c, await reviewJson(deps, loaded.key, number, review), 201);
  });
}
