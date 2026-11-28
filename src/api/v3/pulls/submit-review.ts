import type { TokenClaims } from "../../../enroute/hooks/token";
import { recordAudit } from "../../../lib/audit";
import { approvalStoreFor } from "../../../policy/approval-rules";
import type { PullRecord, ReviewCommentRecord, ReviewRecord } from "../../../store/types";
import { actorFromClaims, type ApiDeps } from "../helpers";
import { announceReviewSubmitted } from "../../announce";
import { reviewCapacity } from "./review-capacity";
import { findPull } from "./shared";

/**
 * Submitting a review, once for both API tiers (0030, 0115).
 *
 * A review is not only a row: it answers a request, removes the reviewer from the waiting
 * list, satisfies a requirement when it approves, is audited, and announces itself. REST
 * did all of that and GraphQL did the row alone, so `gh pr review --approve` recorded an
 * approval that satisfied nothing. The sequence lives here and both callers hand it the
 * same facts.
 */

export type ReviewState = "approved" | "changes_requested" | "commented";

export interface ReviewCommentInput {
  path: string;
  body: string;
  line?: number;
  side?: "LEFT" | "RIGHT";
  startLine?: number;
  startSide?: "LEFT" | "RIGHT";
}

export interface SubmitReviewInput {
  claims: TokenClaims;
  state: ReviewState;
  body: string;
  /** The requirement the approver named (`capacity`, or the UI's `approving_as`). */
  requestedCapacity?: string;
  /** Inline comments submitted with the review (0101). */
  comments?: ReviewCommentInput[];
  /** Request context for the audit row; a GraphQL caller has none. */
  client?: { ip?: string; userAgent?: string };
}

export type SubmitReviewOutcome =
  { ok: true; review: ReviewRecord; pull: PullRecord } | { ok: false; message: string };

export async function submitPullReview(
  deps: ApiDeps,
  key: string,
  requested: Pick<PullRecord, "number">,
  input: SubmitReviewInput,
): Promise<SubmitReviewOutcome> {
  const repo = deps.store.repo(key);
  const pull = await findPull(repo, requested.number);
  if (!pull) return { ok: false, message: "Not Found" };

  const actor = actorFromClaims(input.claims, deps.publicUrl);
  const now = deps.now();
  const approvalStore = approvalStoreFor(deps);

  let capacity: string | undefined;
  let ruleId: string | undefined;
  if (input.state === "approved") {
    const chosen = await reviewCapacity(deps, key, pull, actor.login, input.requestedCapacity);
    if (!chosen.ok) return { ok: false, message: chosen.message };
    capacity = chosen.capacity;
    ruleId = chosen.ruleId;
  } else if (approvalStore) {
    // A later review withdraws the earlier capacity: one per person per pull.
    await approvalStore.deleteSatisfaction(key, pull.number, actor.login);
  }

  const review: ReviewRecord = {
    id: crypto.randomUUID(),
    version: 1,
    pullNumber: pull.number,
    author: actor,
    state: input.state,
    body: input.body,
    commitId: pull.headSha,
    submittedAt: now,
    ...(capacity ? { capacity } : {}),
  };
  await repo.reviews.put(review, 0);

  if (input.state === "approved" && approvalStore && capacity) {
    await approvalStore.putSatisfaction({
      scope: key,
      pullNumber: pull.number,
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

  let current = pull;
  if (
    waiting.length !== (pull.requestedReviewers ?? []).length ||
    waitingTeams.length !== (pull.requestedTeams ?? []).length
  ) {
    current = {
      ...pull,
      requestedReviewers: waiting,
      requestedTeams: waitingTeams,
      version: pull.version + 1,
      updatedAt: now,
    };
    await repo.pulls.put(current, pull.version);
  }

  const commentBodies: string[] = [];
  for (const comment of input.comments ?? []) {
    if (typeof comment.path !== "string" || typeof comment.body !== "string") continue;
    commentBodies.push(comment.body);
    const record: ReviewCommentRecord = {
      id: crypto.randomUUID(),
      version: 1,
      pullNumber: pull.number,
      reviewId: review.id,
      author: actor,
      path: comment.path,
      ...(comment.line !== undefined ? { line: comment.line } : {}),
      ...(comment.side ? { side: comment.side } : {}),
      // A comment submitted with the review may name a range (0101), the same way one
      // posted on its own does; a review is a shape the API accepts, not a second kind.
      ...(comment.startLine !== undefined ? { startLine: comment.startLine } : {}),
      ...(comment.startSide ? { startSide: comment.startSide } : {}),
      body: comment.body,
      createdAt: now,
    };
    await repo.reviewComments.put(record, 0);
  }

  // The review's words and each inline comment name people the same way a comment does
  // (0105). One notification per person, because the subjects are one review.
  const reviewText = [input.body, ...commentBodies]
    .filter((text) => text.trim() !== "")
    .join("\n\n");
  await announceReviewSubmitted(deps, key, current, review, actor, reviewText);

  await recordAudit(deps.store, {
    at: now,
    actor: { sub: input.claims.sub, login: input.claims.login },
    action: "review.submit",
    scope: key,
    target: `${key}#${pull.number}`,
    ...(input.client?.ip ? { ip: input.client.ip } : {}),
    ...(input.client?.userAgent ? { userAgent: input.client.userAgent } : {}),
    detail: { review: input.state, commit_id: pull.headSha },
  });

  return { ok: true, review, pull: current };
}
