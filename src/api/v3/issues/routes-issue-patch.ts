/**
 * `PATCH /repos/:owner/:repo/issues/:number` — the issue edit, and the one write that
 * touches every field at once.
 *
 * Split from the read routes because the edit has its own reason to change: it validates
 * Korrekt's own fields (0094, 0114) before writing anything, and it is where a status
 * change is audited beside the write that made it (0013).
 */

import type { Hono } from "hono";

import { notifyMentions } from "../../../policy/mentions";
import { notify } from "../../../policy/notifications";
import type { IssueRecord, IssueStatus } from "../../../store/types";
import { issuePayload } from "../../../webhooks/payloads";
import {
  accessOf,
  actorFromClaims,
  htmlUrl,
  loadRepo,
  sendJson,
  unprocessable,
  type ApiDeps,
  type ApiEnv,
} from "../helpers";
import { deadlineProblem, readDate, readPriority, readStatus, statusDetail } from "./fields";
import { issueJson } from "./json";
import { resolveParent, writeParent } from "./parents";
import { findIssueByKey, mutateIssue, numberParam, readJson } from "./shared";
import { normaliseLabels, stringList } from "./string-list";

export function registerIssuePatchRoute(api: Hono<ApiEnv>, deps: ApiDeps): void {
  api.patch("/repos/:owner/:repo/issues/:number", async (c) => {
    const loaded = await loadRepo(c, deps, "write");
    if (loaded instanceof Response) return loaded;

    const number = numberParam(c);
    if (!number) return c.json({ message: "Not Found" }, 404);
    const body = await readJson(c);
    if (!body) return unprocessable(c, "A JSON body is required.");

    const repo = deps.store.repo(loaded.key);
    const previous = await findIssueByKey(repo, String(number));
    const actor = actorFromClaims(loaded.claims, deps.publicUrl);
    const now = deps.now();
    let assignedNow: string[] = [];
    let closedNow = false;

    // Korrekt's own fields (0094), read before the write: a value that is neither a date
    // nor one of the four words is refused, never dropped in favour of the old one.
    const priority = readPriority(body.priority);
    if (!priority.ok) return unprocessable(c, priority.message);
    // The status ladder (0114): an unknown word is refused with the five it could have
    // been, and `null` or `""` clears it back to Untriaged.
    const status = readStatus(body.status);
    if (!status.ok) return unprocessable(c, status.message);
    const startOn = readDate("start_on", body.start_on);
    if (!startOn.ok) return unprocessable(c, startOn.message);
    const dueOn = readDate("due_on", body.due_on);
    if (!dueOn.ok) return unprocessable(c, dueOn.message);
    const parent = await resolveParent(c, deps, { scope: loaded.key, number }, body.parent);
    if ("message" in parent) return unprocessable(c, parent.message);
    // Checked on the record the patch will leave behind, so setting one end is judged
    // against the other end already stored.
    const startAfter =
      startOn.value === undefined ? previous?.startOn : (startOn.value ?? undefined);
    const dueAfter = dueOn.value === undefined ? previous?.dueOn : (dueOn.value ?? undefined);
    const deadline = deadlineProblem(startAfter, dueAfter);
    if (deadline) return unprocessable(c, deadline);
    // A status set to what it already is changes nothing, and must not fill the audit log.
    const statusChanges =
      status.value !== undefined && (status.value ?? undefined) !== previous?.status;
    let statusFrom: IssueStatus | undefined;

    const updated = await mutateIssue(
      repo,
      number,
      async (issue) => {
        const next = { ...issue };

        if (typeof body.title === "string") next.title = body.title;
        if (typeof body.body === "string") next.body = body.body;
        if (body.state === "open" || body.state === "closed") {
          next.state = body.state;
          if (body.state === "closed" && issue.state !== "closed") {
            next.closedAt = now;
            closedNow = true;
          }
          if (body.state === "open") delete next.closedAt;
        }
        if (body.labels !== undefined) {
          next.labels = await normaliseLabels(deps, repo, loaded.key, stringList(body.labels));
        }
        if (body.assignees !== undefined) {
          const assignees = stringList(body.assignees);
          assignedNow = assignees.filter((login) => !issue.assignees.includes(login));
          next.assignees = assignees;
        }
        if (typeof body.milestone === "number" || body.milestone === null) {
          if (body.milestone === null) delete next.milestone;
          else next.milestone = body.milestone;
        }
        if (priority.value === null) delete next.priority;
        else if (priority.value !== undefined) next.priority = priority.value;
        if (status.value === null) delete next.status;
        else if (status.value !== undefined) next.status = status.value;
        // Taken from the record this write started from, which a retry re-reads.
        if (status.value !== undefined) statusFrom = issue.status;
        if (startOn.value === null) delete next.startOn;
        else if (startOn.value !== undefined) next.startOn = startOn.value;
        if (dueOn.value === null) delete next.dueOn;
        else if (dueOn.value !== undefined) next.dueOn = dueOn.value;

        next.updatedAt = now;
        return next;
      },
      // Rule 13: the record and the audit entry are one transaction, so a status change
      // that cannot be recorded cannot land.
      statusChanges
        ? {
            c,
            deps,
            audit: (next: IssueRecord) => ({
              action: "issue.status",
              scope: loaded.key,
              target: `${loaded.key}#${number}`,
              detail: statusDetail(statusFrom, next.status),
            }),
          }
        : undefined,
    );

    if (!updated) return c.json({ message: "Not Found" }, 404);
    await writeParent(c, deps, { scope: loaded.key, number }, parent.parent, actor.login);

    deps.webhooks?.emit({
      repo: loaded.key,
      event: "issues",
      action:
        body.state === "closed" && closedNow
          ? "closed"
          : body.state === "open" && previous?.state === "closed"
            ? "reopened"
            : "edited",
      actor,
      data: { issue: issuePayload(updated) },
    });

    await notify(deps, {
      logins: assignedNow,
      actor: actor.login,
      repo: loaded.key,
      subjectType: "issue",
      subjectNumber: number,
      reason: "assign",
      title: updated.title,
      url: htmlUrl(deps, `/${loaded.key}/issues/${number}`),
    });
    if (closedNow) {
      await notify(deps, {
        logins: [updated.author.login],
        actor: actor.login,
        repo: loaded.key,
        subjectType: "issue",
        subjectNumber: number,
        reason: "state_change",
        title: updated.title,
        url: htmlUrl(deps, `/${loaded.key}/issues/${number}`),
      });
    }
    // Only the words the edit changed: re-notifying a mention on every status change would
    // make the notification a copy of the issue (0105).
    if (typeof body.body === "string" && body.body !== previous?.body) {
      await notifyMentions(deps, {
        text: body.body,
        actor: actor.login,
        repo: loaded.key,
        subjectType: "issue",
        subjectNumber: number,
        title: updated.title,
        url: htmlUrl(deps, `/${loaded.key}/issues/${number}`),
      });
    }

    return sendJson(
      c,
      await issueJson(deps, loaded.key, updated, repo, undefined, await accessOf(c)),
    );
  });
}
