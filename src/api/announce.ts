/**
 * What a write tells the rest of the instance (0022, 0025).
 *
 * A notification, a webhook and a mention are consequences of a fact, not of the transport
 * that recorded it: an issue closed through REST and one closed through GraphQL are the
 * same closure and must announce the same things to the same people (0115). So the calls
 * live here, and both tiers make them, instead of each resolver growing its own copy that
 * drifts the first time someone changes one.
 */

import type { Actor, CommentRecord, IssueRecord, PullRecord, ReviewRecord } from "../store/types";
import { notifyMentions } from "../policy/mentions";
import { notify } from "../policy/notifications";
import { commentPayload, issuePayload, pullPayload, reviewPayload } from "../webhooks/payloads";
import { htmlUrl, type ApiDeps } from "./v3/helpers";

const issueUrl = (deps: ApiDeps, key: string, number: number): string =>
  htmlUrl(deps, `/${key}/issues/${number}`);

const pullUrl = (deps: ApiDeps, key: string, number: number): string =>
  htmlUrl(deps, `/${key}/pull/${number}`);

/** An issue was filed: the `issues` webhook, the assignees, and whoever the body named. */
export async function announceIssueOpened(
  deps: ApiDeps,
  key: string,
  issue: IssueRecord,
  actor: Actor,
): Promise<void> {
  const url = issueUrl(deps, key, issue.number);
  deps.webhooks?.emit({
    repo: key,
    event: "issues",
    action: "opened",
    actor,
    data: { issue: issuePayload(issue) },
  });
  await notify(deps, {
    logins: issue.assignees,
    actor: actor.login,
    repo: key,
    subjectType: "issue",
    subjectNumber: issue.number,
    reason: "assign",
    title: issue.title,
    url,
  });
  await notifyMentions(deps, {
    text: issue.body,
    actor: actor.login,
    repo: key,
    subjectType: "issue",
    subjectNumber: issue.number,
    title: issue.title,
    url,
  });
}

/**
 * An issue changed. `previous` is the record the write started from: the difference is what
 * announces, so a patch that changes nothing notifies nobody, and a re-read of the record
 * cannot turn an old assignment into a new one.
 */
export async function announceIssueEdited(
  deps: ApiDeps,
  key: string,
  issue: IssueRecord,
  actor: Actor,
  previous: IssueRecord,
): Promise<void> {
  const url = issueUrl(deps, key, issue.number);
  const closedNow = issue.state === "closed" && previous.state !== "closed";
  const reopened = issue.state === "open" && previous.state === "closed";

  deps.webhooks?.emit({
    repo: key,
    event: "issues",
    action: closedNow ? "closed" : reopened ? "reopened" : "edited",
    actor,
    data: { issue: issuePayload(issue) },
  });

  await notify(deps, {
    logins: issue.assignees.filter((login) => !previous.assignees.includes(login)),
    actor: actor.login,
    repo: key,
    subjectType: "issue",
    subjectNumber: issue.number,
    reason: "assign",
    title: issue.title,
    url,
  });
  if (closedNow) {
    await notify(deps, {
      logins: [issue.author.login],
      actor: actor.login,
      repo: key,
      subjectType: "issue",
      subjectNumber: issue.number,
      reason: "state_change",
      title: issue.title,
      url,
    });
  }
  // Only the words the edit changed: re-notifying a mention on every status change would
  // make the notification a copy of the issue (0105).
  if (issue.body !== previous.body) {
    await notifyMentions(deps, {
      text: issue.body,
      actor: actor.login,
      repo: key,
      subjectType: "issue",
      subjectNumber: issue.number,
      title: issue.title,
      url,
    });
  }
}

/** A comment on an issue: its author and assignees hear, and the body's mentions do too. */
export async function announceIssueComment(
  deps: ApiDeps,
  key: string,
  issue: IssueRecord,
  comment: CommentRecord,
  actor: Actor,
): Promise<void> {
  const url = issueUrl(deps, key, issue.number);
  deps.webhooks?.emit({
    repo: key,
    event: "issue_comment",
    action: "created",
    actor,
    data: { issue: issuePayload(issue), comment: commentPayload(comment) },
  });
  await notify(deps, {
    logins: [issue.author.login, ...issue.assignees],
    actor: actor.login,
    repo: key,
    subjectType: "issue",
    subjectNumber: issue.number,
    reason: "comment",
    title: issue.title,
    url,
  });
  await notifyMentions(deps, {
    text: comment.body,
    actor: actor.login,
    repo: key,
    subjectType: "issue",
    subjectNumber: issue.number,
    title: issue.title,
    url,
  });
}

/** A pull request was opened; `logins` is who is waiting on it (the repository's owner). */
export async function announcePullOpened(
  deps: ApiDeps,
  key: string,
  pull: PullRecord,
  actor: Actor,
  logins: Array<string | undefined>,
): Promise<void> {
  const url = pullUrl(deps, key, pull.number);
  deps.webhooks?.emit({
    repo: key,
    event: "pull_request",
    action: "opened",
    actor,
    data: { pull_request: pullPayload(pull) },
  });
  await notify(deps, {
    logins,
    actor: actor.login,
    repo: key,
    subjectType: "pull",
    subjectNumber: pull.number,
    reason: "review_requested",
    title: pull.title,
    url,
  });
  await notifyMentions(deps, {
    text: pull.body,
    actor: actor.login,
    repo: key,
    subjectType: "pull",
    subjectNumber: pull.number,
    title: pull.title,
    url,
  });
}

/** A pull request changed: closed, reopened, or edited, said in the webhook's words. */
export function announcePullEdited(
  deps: ApiDeps,
  key: string,
  pull: PullRecord,
  actor: Actor,
  previous: PullRecord,
): void {
  deps.webhooks?.emit({
    repo: key,
    event: "pull_request",
    action:
      pull.state === "closed" && previous.state !== "closed"
        ? "closed"
        : pull.state === "open" && previous.state === "closed"
          ? "reopened"
          : "edited",
    actor,
    data: { pull_request: pullPayload(pull) },
  });
}

/** A submitted review: the author hears, the words mention who they mention, the webhook fires. */
export async function announceReviewSubmitted(
  deps: ApiDeps,
  key: string,
  pull: PullRecord,
  review: ReviewRecord,
  actor: Actor,
  reviewText: string,
): Promise<void> {
  await notify(deps, {
    logins: [pull.author.login],
    actor: actor.login,
    repo: key,
    subjectType: "pull",
    subjectNumber: pull.number,
    // A review that landed is a comment on the pull, not a request for one: the row used
    // to read "requested your review on" to the person who just got reviewed (0022).
    reason: "comment",
    title: pull.title,
    url: pullUrl(deps, key, pull.number),
  });
  if (reviewText.trim() !== "") {
    await notifyMentions(deps, {
      text: reviewText,
      actor: actor.login,
      repo: key,
      subjectType: "pull",
      subjectNumber: pull.number,
      title: pull.title,
      url: htmlUrl(deps, `/${key}/pulls?selected=${pull.number}`),
    });
  }
  deps.webhooks?.emit({
    repo: key,
    event: "pull_request_review",
    action: "submitted",
    actor,
    data: { pull_request: pullPayload(pull), review: reviewPayload(review) },
  });
}
