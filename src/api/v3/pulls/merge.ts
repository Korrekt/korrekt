import { EnrouteError } from "../../../enroute/grpc/status";
import { notify } from "../../../policy/notifications";
import { pullPayload } from "../../../webhooks/payloads";
import { announceCommit } from "../commit-events";
import { MergeRefused, squashMerge } from "../../../policy/merge";
import type { Actor, PullRecord } from "../../../store/types";
import { log } from "../../../lib/logger";
import { htmlUrl, type ApiDeps } from "../helpers";

import { mergeability } from "./gate";
import { closeLinkedIssues } from "./linked-issues";
import { protectionFor } from "./rules";
import { branchSha, findPull, mutatePullWithAudit } from "./shared";

export interface MergeRequestOptions {
  /** The head the caller saw; a mismatch refuses rather than merge a new push. */
  expectedHeadSha?: string;
  commitTitle?: string;
  commitMessage?: string;
  /** Set by the merge queue, so the audit record says how the merge happened. */
  fromQueue?: boolean;
}

export type MergeOutcome =
  { ok: true; commitId: string; pull: PullRecord } | { ok: false; status: number; message: string };

/**
 * The one squash-merge implementation, shared by the REST endpoint and the
 * merge queue. Re-reading the pull here matters: a queue entry may have waited
 * while the author pushed again.
 */
export async function mergePullRequest(
  deps: ApiDeps,
  key: string,
  requested: PullRecord,
  actor: Actor,
  options: MergeRequestOptions = {},
): Promise<MergeOutcome> {
  const repo = deps.store.repo(key);
  const pull = await findPull(repo, requested.number);
  if (!pull) return { ok: false, status: 404, message: "Not Found" };
  if (pull.state !== "open") {
    return { ok: false, status: 405, message: "Pull request is not open" };
  }
  if (options.expectedHeadSha && options.expectedHeadSha !== pull.headSha) {
    return {
      ok: false,
      status: 409,
      message: "Head branch was modified. Review and try again.",
    };
  }

  const targetTip = await branchSha(deps, key, pull.baseRef);
  if (!targetTip) {
    return { ok: false, status: 422, message: "The base branch no longer exists." };
  }

  const status = await mergeability(deps, key, repo, pull);
  if (!status.mergeable) {
    return {
      ok: false,
      status: status.state === "blocked" ? 405 : 422,
      message: status.message,
    };
  }

  const committer = {
    name: actor.name ?? actor.login,
    email: actor.email ?? `${actor.login}@localhost`,
  };
  const author = {
    name: pull.author.name ?? pull.author.login,
    email: pull.author.email ?? `${pull.author.login}@localhost`,
  };

  try {
    const merged = await squashMerge(deps.enroute, {
      key,
      number: pull.number,
      title: options.commitTitle?.trim() || pull.title,
      body: options.commitMessage?.trim() || pull.body,
      headSha: pull.headSha,
      targetRef: `refs/heads/${pull.baseRef}`,
      targetTip,
      author,
      merger: committer,
    });

    // A merge is a push as far as a pipeline and a webhook subscriber are concerned, but
    // Enroute does not call `post_receive` for `CreateCommit`; every commit Korrekt makes
    // is announced the same way. Fire and forget: the merge already happened.
    announceCommit(deps, {
      repoKey: key,
      branch: pull.baseRef,
      before: targetTip,
      after: merged.commitId,
      actor,
      message: merged.message,
      timestamp: deps.now(),
    });

    const now = deps.now();
    // Every merge passes here — REST, GraphQL and the merge queue — so this is the one
    // place an audit record cannot be missed, cannot be written twice, and cannot land
    // without the merge it describes (0038).
    const updated = await mutatePullWithAudit(
      deps,
      repo,
      key,
      pull.number,
      (current) => ({
        ...current,
        state: "merged",
        mergedBy: actor,
        mergedAt: now,
        mergeCommit: merged.commitId,
        closedAt: now,
        updatedAt: now,
      }),
      (mergedPull) => ({
        id: `pull-merge-${key}-${mergedPull.number}-${mergedPull.version}`,
        version: 1,
        at: now,
        actor: { sub: actor.sub, login: actor.login },
        action: "pull.merge",
        scope: key,
        target: `${key}#${mergedPull.number}`,
        detail: {
          sha: merged.commitId,
          head_sha: pull.headSha,
          merge_queue: options.fromQueue === true,
        },
      }),
    );
    if (!updated) return { ok: false, status: 404, message: "Not Found" };

    deps.webhooks?.emit({
      repo: key,
      event: "pull_request",
      action: "closed",
      actor,
      data: { pull_request: pullPayload(updated) },
    });

    try {
      await closeLinkedIssues(deps, key, updated, actor);
    } catch (error) {
      // The merge is already a commit; a failed read here leaves the issues open.
      log.warn("could not read the issues the merge named", {
        repo: key,
        pull: pull.number,
        ...(error instanceof Error ? { error: error.message } : {}),
      });
    }

    // The source branch is not the merge itself; deleting it is an ordinary
    // ref update, and only when the rule for it allows deletion.
    const headRule = await protectionFor(repo, `refs/heads/${pull.headRef}`);
    if (pull.headRef !== pull.baseRef && !headRule?.blockDelete) {
      try {
        await deps.enroute.updateRefs(key, [
          { refname: `refs/heads/${pull.headRef}`, oldObjectId: pull.headSha },
        ]);
      } catch (error) {
        log.warn("could not delete merged head branch", { branch: pull.headRef, error });
      }
    }

    await notify(deps, {
      logins: [pull.author.login],
      actor: actor.login,
      repo: key,
      subjectType: "pull",
      subjectNumber: pull.number,
      reason: "merge",
      title: pull.title,
      url: htmlUrl(deps, `/${key}/pull/${pull.number}`),
    });

    return { ok: true, commitId: merged.commitId, pull: updated };
  } catch (error) {
    if (error instanceof MergeRefused) {
      return { ok: false, status: error.status, message: error.message };
    }
    if (error instanceof EnrouteError && (error.code === 9 || error.code === 10)) {
      return {
        ok: false,
        status: 409,
        message: "The base branch moved while merging; try again.",
      };
    }
    throw error;
  }
}
