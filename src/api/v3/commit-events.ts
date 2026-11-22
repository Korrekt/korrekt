/**
 * Announcing a commit Korrekt made itself.
 *
 * Enroute runs `post_receive` for a client push and nothing for `CreateCommit`, so a merge
 * or a contents write would otherwise be invisible: no pipeline, and no `push` webhook for
 * a subscriber to filter on. Every write path calls `announceCommit` for that reason, and
 * the merge path has no trigger of its own any more (0011, 0025).
 */

import { createPushTrigger } from "../../ci/trigger";
import { log } from "../../lib/logger";
import type { Actor } from "../../store/types";
import { pushCommitPayload, pushPayload } from "../../webhooks/payloads";
import type { ApiDeps } from "./helpers";

export interface CommitAnnouncement {
  repoKey: string;
  /** `main` or `refs/heads/main`; only a branch is a push. */
  branch: string;
  /** The tip the commit was written on. */
  before: string;
  /** The commit itself. */
  after: string;
  actor: Actor;
  /** The commit's message, which is what `head_commit` carries. */
  message: string;
  /** Unix seconds; defaults to the deps clock. */
  timestamp?: number;
}

/**
 * Announce one commit Korrekt made: the `push` webhook a subscriber sees, and the pipeline
 * `post_receive` would have started. Both are best effort — the commit already landed, so
 * a webhook or pipeline that cannot run is logged and never thrown at the write that made
 * the commit (0025).
 */
export function announceCommit(deps: ApiDeps, input: CommitAnnouncement): void {
  const ref = input.branch.startsWith("refs/") ? input.branch : `refs/heads/${input.branch}`;
  // No new tip means no commit: a deletion is not a push, and a refused write must
  // announce nothing at all.
  if (!input.after || !ref.startsWith("refs/heads/")) return;

  const author = {
    name: input.actor.name ?? input.actor.login,
    email: input.actor.email ?? "",
    login: input.actor.login,
  };
  const head = pushCommitPayload({
    id: input.after,
    message: input.message,
    timestamp: input.timestamp ?? deps.now(),
    author,
    url: `${deps.publicUrl}/${input.repoKey}/commit/${input.after}`,
  });

  deps.webhooks?.emit({
    repo: input.repoKey,
    event: "push",
    actor: input.actor,
    data: pushPayload({
      ref,
      before: input.before,
      after: input.after,
      created: false,
      deleted: false,
      forced: false,
      compare: `${deps.publicUrl}/${input.repoKey}/compare/${input.before}...${input.after}`,
      commits: [head],
      pusher: { name: author.name, email: author.email },
    }),
  });

  // A pipeline that cannot be read must never fail a write that already happened; the
  // trigger catches its own failures, and this catch is the same promise for anything it
  // does not.
  void createPushTrigger(deps)({ repoKey: input.repoKey, ref, after: input.after }).catch(
    (error: unknown) => {
      log.warn("could not announce a commit to CI", {
        repo: input.repoKey,
        ref,
        error: error instanceof Error ? error.message : String(error),
      });
    },
  );
}
