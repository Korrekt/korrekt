/** Labels, milestones, issues and the comments on them (0068). */

import { labelColour } from "../../api/v3/issues";
import { ledgerKey } from "../ledger";
import type { SourceClient, SourceComment } from "../source";
import type { CommentRecord, IssueRecord, LabelRecord, MilestoneRecord } from "../../store/types";
import {
  actorFor,
  advanceCounter,
  importRecord,
  mappedLogin,
  mappedLogins,
  noteExisting,
  skip,
} from "./shared";
import type { Context } from "./types";

export async function importLabels(context: Context, source: SourceClient): Promise<void> {
  for (const label of await source.labels()) {
    const record: LabelRecord = {
      id: label.name,
      version: 1,
      name: label.name,
      color: labelColour(label.color),
      description: label.description,
    };
    await importRecord(context, {
      type: "label",
      sourceId: label.id,
      targetKind: "label",
      targetId: label.name,
      label: `label "${label.name}"`,
      collection: context.repository.labels,
      record,
    });
  }
}

export async function importMilestones(context: Context, source: SourceClient): Promise<void> {
  let highest = 0;
  for (const milestone of await source.milestones()) {
    highest = Math.max(highest, milestone.number);
    // A record already in the ledger is not re-attributed and does not report its author
    // again: the second run should be quiet about what the first one settled.
    const known = context.entries.has(ledgerKey("milestone", milestone.id));
    const editor = known
      ? undefined
      : actorFor(context, milestone.creator, `milestone "${milestone.title}"`);
    const record: MilestoneRecord = {
      id: String(milestone.number),
      version: 1,
      number: milestone.number,
      title: milestone.title,
      description: milestone.description,
      state: milestone.state,
      ...(milestone.dueOn !== undefined ? { dueOn: milestone.dueOn } : {}),
      createdAt: milestone.createdAt ?? context.now(),
      updatedAt: milestone.updatedAt ?? milestone.createdAt ?? context.now(),
      ...(editor?.ok ? { creator: editor.actor } : {}),
    };
    await importRecord(context, {
      type: "milestone",
      sourceId: milestone.id,
      ...(milestone.updatedAt !== undefined ? { sourceUpdatedAt: milestone.updatedAt } : {}),
      targetKind: "milestone",
      targetId: record.id,
      targetNumber: milestone.number,
      label: `milestone "${milestone.title}"`,
      collection: context.repository.milestones,
      record,
    });
  }
  if (!context.dryRun) await advanceCounter(context.repository, "milestone", highest);
}

/**
 * Comments on an issue or a pull. The source keeps both in one list; Korrekt records
 * which subject the number belongs to, because the two namespaces share a number.
 */
export async function importComments(
  context: Context,
  source: SourceClient,
  subjectType: "issue" | "pull",
  number: number,
  comments: SourceComment[],
): Promise<void> {
  for (const comment of comments) {
    if (context.entries.has(ledgerKey("comment", comment.id))) {
      noteExisting(context, {
        type: "comment",
        sourceId: comment.id,
        ...(comment.updatedAt !== undefined ? { sourceUpdatedAt: comment.updatedAt } : {}),
        targetKind: "comment",
        targetId: "",
        targetNumber: number,
      });
      continue;
    }
    const where = `comment ${comment.id} on ${subjectType} #${number}`;
    if (comment.createdAt === undefined) {
      skip(context, "comment", comment.id, "the source comment has no creation time");
      continue;
    }
    const author = actorFor(context, comment.author, where);
    if (!author.ok) {
      skip(context, "comment", comment.id, author.reason);
      continue;
    }
    const record: CommentRecord = {
      id: crypto.randomUUID(),
      version: 1,
      subjectType,
      subjectNumber: number,
      author: author.actor,
      body: comment.body,
      createdAt: comment.createdAt,
      updatedAt: comment.updatedAt ?? comment.createdAt,
    };
    await importRecord(context, {
      type: "comment",
      sourceId: comment.id,
      ...(comment.updatedAt !== undefined ? { sourceUpdatedAt: comment.updatedAt } : {}),
      targetKind: "comment",
      targetId: record.id,
      targetNumber: number,
      label: `${where}`,
      collection: context.repository.comments,
      record,
    });
  }
}

export async function importIssues(context: Context, source: SourceClient): Promise<number> {
  let highest = 0;
  for (const issue of await source.issues()) {
    highest = Math.max(highest, issue.number);
    const comments = await source.comments(issue.number);
    const known = context.entries.has(ledgerKey("issue", issue.id));
    const where = `issue #${issue.number}`;

    if (!known) {
      if (issue.createdAt === undefined) {
        skip(context, "issue", issue.id, "the source issue has no creation time");
        continue;
      }
      const author = actorFor(context, issue.author, where);
      if (!author.ok) {
        skip(context, "issue", issue.id, author.reason);
        continue;
      }
      const carried = comments.filter((comment) =>
        mappedLogin(context, comment.author?.login),
      ).length;
      const record: IssueRecord = {
        id: String(issue.number),
        version: 1,
        number: issue.number,
        title: issue.title,
        body: issue.body,
        state: issue.state,
        locked: false,
        author: author.actor,
        assignees: mappedLogins(context, issue.assignees, `assignee on issue #${issue.number}`),
        labels: issue.labels,
        ...(issue.milestone !== undefined ? { milestone: issue.milestone } : {}),
        commentCount: carried,
        createdAt: issue.createdAt,
        updatedAt: issue.updatedAt ?? issue.createdAt,
        ...(issue.closedAt !== undefined ? { closedAt: issue.closedAt } : {}),
      };
      const outcome = await importRecord(context, {
        type: "issue",
        sourceId: issue.id,
        ...(issue.updatedAt !== undefined ? { sourceUpdatedAt: issue.updatedAt } : {}),
        targetKind: "issue",
        targetId: record.id,
        targetNumber: issue.number,
        label: `issue #${issue.number}`,
        collection: context.repository.issues,
        record,
      });
      if (outcome === "imported") context.safeIssues.add(issue.number);
    } else {
      noteExisting(context, {
        type: "issue",
        sourceId: issue.id,
        ...(issue.updatedAt !== undefined ? { sourceUpdatedAt: issue.updatedAt } : {}),
        targetKind: "issue",
        targetId: String(issue.number),
      });
      context.safeIssues.add(issue.number);
    }

    const safe = context.safeIssues.has(issue.number);
    const present =
      safe && (context.dryRun || (await context.repository.issues.has(String(issue.number))));
    if (present) {
      await importComments(context, source, "issue", issue.number, comments);
    } else if (comments.length > 0) {
      context.report.notes.push(
        `issue #${issue.number} was not imported by this run; its ${comments.length} comment(s) were left alone`,
      );
    }
  }
  return highest;
}
