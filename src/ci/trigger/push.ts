/**
 * A run started by a push, and the pull requests whose head that push moved.
 *
 * This is also where the pull request record learns its head moved: a push is the only way
 * that happens, so `synchronize` and targeted dismissal (0037) live here rather than in a
 * route.
 */

import { computePullStats, type ApiDeps } from "../../api/v3/helpers";
import { log } from "../../lib/logger";
import { dismissOnPush } from "../../policy/approval-rules";
import type { PullStats, RepoStore } from "../../store/types";
import { BUILD_TARGETS } from "../config";
import { createRun } from "../queue";
import { loadPipelineAt } from "../source";
import { startPullRequestRun, type PushTriggerInput } from "./pull";

/**
 * Moves a pull request's recorded head to the commit just pushed — the `synchronize` half
 * of "opened or its head moved".
 *
 * Without it the record says the head is a commit the branch left behind, and every reader
 * of `headSha` — the diff, the check rollup, the stale-review decision — answers about code
 * that is no longer there. Compare-and-set in a small loop because the merge queue and the
 * review routes write the same record.
 */
async function moveHead(
  store: RepoStore,
  pullId: string,
  headSha: string,
  now: number,
  stats?: PullStats,
): Promise<void> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const current = await store.pulls.get(pullId);
    if (!current || current.headSha === headSha) return;
    try {
      // The size is written with the head: a push that moved it leaves the stored totals
      // describing the commit the branch just left, and a reader would answer null for
      // work it can see. Absent when the head is another repository's, which no diff here
      // can read.
      await store.pulls.put(
        {
          ...current,
          headSha,
          updatedAt: now,
          version: current.version + 1,
          ...(stats ? { stats } : {}),
        },
        current.version,
      );
      return;
    } catch {
      // Another writer got there first; re-read and retry.
    }
  }
  log.warn("could not record the new head of a pull request", { pull: pullId });
}

/**
 * Update the pull requests in other repositories whose head is this repository's branch.
 *
 * A cross-repository head is not run here: the pipeline and the commit belong to this
 * repository, the checks a pull's gate reads belong to that one, and a run started in the
 * wrong place reports under a check name nobody merges on. Moving the head is still
 * required, or the pull points at a commit that no longer exists on the branch.
 */
async function moveForeignHeads(
  deps: ApiDeps,
  repoKey: string,
  branch: string,
  headSha: string,
): Promise<void> {
  for (const meta of await deps.store.repositories.list()) {
    if (meta.key === repoKey) continue;
    const other = deps.store.repo(meta.key);
    for (const pull of await other.pulls.list()) {
      if (pull.state !== "open" || pull.headRepo !== repoKey || pull.headRef !== branch) continue;
      await moveHead(other, pull.id, headSha, deps.now());
    }
  }
}

export function createPushTrigger(deps: ApiDeps): (input: PushTriggerInput) => Promise<void> {
  return async (input) => {
    if (!input.after || !input.ref.startsWith("refs/heads/")) return;

    try {
      const store = deps.store.repo(input.repoKey);
      const branch = input.ref.replace(/^refs\/heads\//, "");
      const pull = (await store.pulls.list()).find(
        (candidate) => candidate.state === "open" && candidate.headRef === branch,
      );

      // A push is the only way a head branch moves, so `synchronize` happens here
      // whether or not a pipeline exists. Targeted dismissal (0037) keeps the
      // approvals whose paths the push did not touch and drops the rest; a missed
      // dismissal only fails closed, because a satisfaction from an older head is
      // not counted for the current one.
      if (pull) {
        const previous = pull.headSha;
        // Measured before the head moves, and off the hook's path: `onPush` is fired and
        // forgotten, so the push is never waiting on this diff.
        const stats = await computePullStats(deps.enroute, input.repoKey, {
          number: pull.number,
          headSha: input.after,
          baseSha: pull.baseSha,
          ...(pull.headRepo !== undefined ? { headRepo: pull.headRepo } : {}),
        });
        await moveHead(store, pull.id, input.after, deps.now(), stats);
        await dismissOnPush(deps, input.repoKey, pull, previous, input.after).catch((error) => {
          log.warn("could not dismiss stale approvals", {
            repo: input.repoKey,
            pull: pull.number,
            error: error instanceof Error ? error.message : String(error),
          });
        });
      }

      const found = await loadPipelineAt(deps, input.repoKey, input.after);
      if (found.kind !== "parsed") {
        // A missing pipeline is the normal case; only a broken one is worth a line.
        if (found.kind === "invalid") {
          log.warn("not starting a run: the pipeline is not valid", {
            repo: input.repoKey,
            errors: found.errors.slice(0, 5),
          });
        }
        return;
      }

      // A pull request in another repository can name this one's branch as its head. Those
      // heads move here, and the pull lives over there, so the scan is across repositories
      // rather than inside this one.
      await moveForeignHeads(deps, input.repoKey, branch, input.after);

      // A branch with an open pull request is tested as that pull request, once: two runs of
      // one pipeline on one commit report under the same check names and race to overwrite
      // each other, and the pull request is the thing a reviewer gates on.
      if (pull && found.pipeline.builds?.pull_request === BUILD_TARGETS.pull_request) {
        await startPullRequestRun(deps, {
          repoKey: input.repoKey,
          number: pull.number,
          headRef: pull.headRef,
          headSha: input.after,
          baseRef: pull.baseRef,
          baseSha: pull.baseSha,
        });
        return;
      }

      if (found.pipeline.builds?.push !== BUILD_TARGETS.push) {
        log.info("not starting a run: the pipeline does not claim push", {
          repo: input.repoKey,
          events: found.pipeline.events,
        });
        return;
      }

      const run = await createRun(store, {
        repo: input.repoKey,
        sha: input.after,
        ref: input.ref,
        event: "push",
        pipeline: found.pipeline,
        createdBy: "push",
        now: deps.now(),
      });
      log.info("run queued from a push", { repo: input.repoKey, run: run.number });
    } catch (error) {
      log.warn("could not start a run from a push", {
        repo: input.repoKey,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  };
}
