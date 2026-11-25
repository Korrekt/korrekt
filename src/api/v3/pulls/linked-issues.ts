import { notify } from "../../../policy/notifications";
import type { Actor, IssueRecord, PullRecord } from "../../../store/types";
import { log } from "../../../lib/logger";
import { htmlUrl, putWithAuditInput, type ApiDeps } from "../helpers";

/**
 * Closes the issues the merged pull's own text asked for (0078).
 *
 * Runs after the merge is durable and never fails it: the commit exists and the pull is
 * merged, so a failure here leaves an issue open — visible, and fixable — where failing
 * the request would claim the merge did not happen. Each close is its own audited write,
 * with the merger as the actor.
 */
export async function closeLinkedIssues(
  deps: ApiDeps,
  key: string,
  pull: PullRecord,
  actor: Actor,
): Promise<number> {
  const repo = deps.store.repo(key);
  const targets = (await repo.closingLinks?.(pull.number)) ?? [];
  let closed = 0;
  for (const number of targets) {
    const issue = await repo.issues.get(String(number));
    // A number that names a pull is not in the issues collection, so "same-repository
    // issues only" is the lookup's own answer rather than a second check.
    if (!issue || issue.state !== "open") continue;
    const now = deps.now();
    const next: IssueRecord = {
      ...issue,
      state: "closed",
      closedAt: now,
      updatedAt: now,
      version: issue.version + 1,
    };
    try {
      await putWithAuditInput({ store: deps.store }, repo.issues, next, issue.version, {
        at: now,
        actor: { sub: actor.sub, login: actor.login },
        action: "issue.close",
        scope: key,
        target: `${key}#${number}`,
        detail: { by: "merge", pull: pull.number },
      });
      closed += 1;
      await notify(deps, {
        logins: [issue.author.login],
        actor: actor.login,
        repo: key,
        subjectType: "issue",
        subjectNumber: number,
        reason: "state_change",
        title: issue.title,
        url: htmlUrl(deps, `/${key}/issues/${number}`),
      }).catch(() => {
        // A notification is not the record; the close already landed.
      });
    } catch (error) {
      // One issue that will not close does not stop the others, and does not undo a merge.
      log.warn("could not close an issue the merge named", {
        repo: key,
        issue: number,
        pull: pull.number,
        ...(error instanceof Error ? { error: error.message } : {}),
      });
    }
  }
  return closed;
}
