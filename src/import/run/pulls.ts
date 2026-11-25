/** Pull requests, their comments, reviews and review comments (0068). */

import { importedActor } from "../authors";
import { ledgerKey } from "../ledger";
import type { SourceClient } from "../source";
import type { PullRecord, ReviewCommentRecord, ReviewRecord } from "../../store/types";
import { importComments } from "./content";
import {
  actorFor,
  importRecord,
  mappedLogin,
  mappedLogins,
  noteExisting,
  noteUnmapped,
  skip,
} from "./shared";
import type { Context } from "./types";

function pullState(pull: { merged: boolean; state: "open" | "closed" }): PullRecord["state"] {
  return pull.merged ? "merged" : pull.state;
}

export async function importPulls(
  context: Context,
  source: SourceClient,
  sourceFullName: string,
): Promise<number> {
  let highest = 0;
  for (const pull of await source.pulls()) {
    highest = Math.max(highest, pull.number);
    const where = `pull #${pull.number}`;
    const known = context.entries.has(ledgerKey("pull", pull.id));

    if (!known) {
      if (pull.createdAt === undefined) {
        skip(context, "pull", pull.id, "the source pull has no creation time");
        continue;
      }
      if (!pull.headRef || !pull.headSha || !pull.baseRef || !pull.baseSha) {
        skip(context, "pull", pull.id, "the source pull does not name a head and base commit");
        continue;
      }
      const author = actorFor(context, pull.author, where);
      if (!author.ok) {
        skip(context, "pull", pull.id, author.reason);
        continue;
      }
      const mergedLogin = mappedLogin(context, pull.mergedBy?.login);
      if (pull.mergedBy && !mergedLogin) {
        noteUnmapped(context, pull.mergedBy.login, `merger of pull #${pull.number}`);
      }
      const mergedBy =
        pull.mergedBy && mergedLogin
          ? importedActor(context.sourceBase, pull.mergedBy.login, mergedLogin)
          : undefined;
      const record: PullRecord = {
        id: String(pull.number),
        version: 1,
        number: pull.number,
        title: pull.title,
        body: pull.body,
        state: pullState(pull),
        draft: pull.draft,
        author: author.actor,
        headRef: pull.headRef,
        headSha: pull.headSha,
        ...(pull.headRepo && pull.headRepo !== sourceFullName ? { headRepo: pull.headRepo } : {}),
        baseRef: pull.baseRef,
        baseSha: pull.baseSha,
        labels: pull.labels,
        assignees: mappedLogins(context, pull.assignees, `assignee on pull #${pull.number}`),
        requestedReviewers: mappedLogins(
          context,
          pull.requestedReviewers,
          `reviewer on pull #${pull.number}`,
        ),
        ...(pull.milestone !== undefined ? { milestone: pull.milestone } : {}),
        ...(mergedBy ? { mergedBy } : {}),
        ...(pull.mergedAt !== undefined ? { mergedAt: pull.mergedAt } : {}),
        ...(pull.mergeCommit ? { mergeCommit: pull.mergeCommit } : {}),
        ...(pull.closedAt !== undefined ? { closedAt: pull.closedAt } : {}),
        createdAt: pull.createdAt,
        updatedAt: pull.updatedAt ?? pull.createdAt,
      };
      const outcome = await importRecord(context, {
        type: "pull",
        sourceId: pull.id,
        ...(pull.updatedAt !== undefined ? { sourceUpdatedAt: pull.updatedAt } : {}),
        targetKind: "pull",
        targetId: record.id,
        targetNumber: pull.number,
        label: `pull #${pull.number}`,
        collection: context.repository.pulls,
        record,
      });
      if (outcome === "imported") context.safePulls.add(pull.number);
    } else {
      noteExisting(context, {
        type: "pull",
        sourceId: pull.id,
        ...(pull.updatedAt !== undefined ? { sourceUpdatedAt: pull.updatedAt } : {}),
        targetKind: "pull",
        targetId: String(pull.number),
      });
      context.safePulls.add(pull.number);
    }

    const safe = context.safePulls.has(pull.number);
    const targetExists =
      safe && (context.dryRun || (await context.repository.pulls.has(String(pull.number))));
    if (!targetExists) {
      context.report.notes.push(
        `pull #${pull.number} was not imported by this run; its comments and reviews were not read`,
      );
      continue;
    }

    const comments = await source.comments(pull.number);
    await importComments(context, source, "pull", pull.number, comments);

    const reviews = await source.reviews(pull.number);
    const reviewTargets = new Map<string, string>();
    for (const review of reviews) {
      const entry = context.entries.get(ledgerKey("review", review.id));
      if (entry) {
        reviewTargets.set(review.id, entry.targetId);
        noteExisting(context, {
          type: "review",
          sourceId: review.id,
          ...(review.submittedAt !== undefined ? { sourceUpdatedAt: review.submittedAt } : {}),
          targetKind: "review",
          targetId: entry.targetId,
        });
        continue;
      }

      if (review.submittedAt === undefined) {
        skip(context, "review", review.id, "the source review has no submission time");
        continue;
      }
      const author = actorFor(
        context,
        review.author,
        `review ${review.id} on pull #${pull.number}`,
      );
      if (!author.ok) {
        skip(context, "review", review.id, author.reason);
        continue;
      }

      const record: ReviewRecord = {
        id: crypto.randomUUID(),
        version: 1,
        pullNumber: pull.number,
        author: author.actor,
        state: review.state,
        body: review.body,
        // An absent commit id means "the source did not say which head this saw". The
        // empty string never matches a head, so an approval cannot become current by
        // accident; it is stale by construction rather than guessed current.
        commitId: review.commitId ?? "",
        submittedAt: review.submittedAt,
      };
      const outcome = await importRecord(context, {
        type: "review",
        sourceId: review.id,
        ...(review.submittedAt !== undefined ? { sourceUpdatedAt: review.submittedAt } : {}),
        targetKind: "review",
        targetId: record.id,
        targetNumber: pull.number,
        label: `review ${review.id} on pull #${pull.number}`,
        collection: context.repository.reviews,
        record,
      });
      if (outcome === "imported") reviewTargets.set(review.id, record.id);
    }

    const reviewComments = await source.reviewComments(
      pull.number,
      reviews.map((review) => review.id),
    );
    for (const comment of reviewComments) {
      if (context.entries.has(ledgerKey("review-comment", comment.id))) {
        noteExisting(context, {
          type: "review-comment",
          sourceId: comment.id,
          targetKind: "review-comment",
          targetId: "",
          targetNumber: pull.number,
        });
        continue;
      }
      const targetReview = comment.reviewId ? reviewTargets.get(comment.reviewId) : undefined;
      if (comment.createdAt === undefined) {
        skip(context, "review-comment", comment.id, "the source comment has no creation time");
        continue;
      }
      const author = actorFor(
        context,
        comment.author,
        `review comment ${comment.id} on pull #${pull.number}`,
      );
      if (!author.ok) {
        skip(context, "review-comment", comment.id, author.reason);
        continue;
      }
      const replyEntry = comment.inReplyToId
        ? context.entries.get(ledgerKey("review-comment", comment.inReplyToId))
        : undefined;
      const record: ReviewCommentRecord = {
        id: crypto.randomUUID(),
        version: 1,
        pullNumber: pull.number,
        ...(targetReview ? { reviewId: targetReview } : {}),
        author: author.actor,
        path: comment.path,
        ...(comment.line !== undefined ? { line: comment.line } : {}),
        ...(comment.side ? { side: comment.side } : {}),
        body: comment.body,
        ...(replyEntry ? { inReplyTo: replyEntry.targetId } : {}),
        createdAt: comment.createdAt,
      };
      await importRecord(context, {
        type: "review-comment",
        sourceId: comment.id,
        ...(comment.createdAt !== undefined ? { sourceUpdatedAt: comment.createdAt } : {}),
        targetKind: "review-comment",
        targetId: record.id,
        targetNumber: pull.number,
        label: `review comment ${comment.id} on pull #${pull.number}`,
        collection: context.repository.reviewComments,
        record,
      });
    }
  }
  return highest;
}
