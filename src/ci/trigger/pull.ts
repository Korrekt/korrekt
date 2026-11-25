/**
 * A run of the pipeline at a pull request's head.
 *
 * It builds the *proposed head* — the commit the reviewer is reading, and the commit the
 * merge would take — so the check that gates the merge lands on the commit the merge would
 * otherwise skip (D38).
 */

import { log } from "../../lib/logger";
import type { ApiDeps } from "../../api/v3/helpers";
import type { RepoStore, RunRecord } from "../../store/types";
import { BUILD_TARGETS } from "../config";
import { cancelRun, createRun } from "../queue";
import { loadPipelineAt } from "../source";

export interface PushTriggerInput {
  repoKey: string;
  ref: string;
  /** The new tip. A deleted ref has none and is never a run. */
  after?: string;
}

/** A pull request, as much of it as a run needs to describe what it tested. */
export interface PullRequestRunInput {
  repoKey: string;
  /** The pull request number, recorded on the run so a reviewer can tell them apart. */
  number: number;
  /** The head branch name, without `refs/heads/`. */
  headRef: string;
  headSha: string;
  /** The base branch name, without `refs/heads/`. */
  baseRef: string;
  baseSha: string;
}

/**
 * Both ends of the comparison a pull request run tested, as `RunRecord.pull` carries them.
 */
export type PullRunCoordinates = NonNullable<RunRecord["pull"]>;

export function pullCoordinatesOf(run: RunRecord): PullRunCoordinates | undefined {
  return run.pull;
}

/**
 * Cancels every unfinished run this one would race with.
 *
 * Two shapes qualify, and both matter:
 *
 * - another `pull_request` run for the same head branch — the head moved, so the old run
 *   tests code nobody is reviewing any more;
 * - any unfinished run for the same commit, whatever started it — a push that landed
 *   before the pull request existed tested this exact commit, and its jobs report under the
 *   same check names, so leaving it alive would leave two runs writing one name.
 *
 * Cancel-then-create is the order, and the order is the guarantee: `cancelRun` settles the
 * jobs, `completeJob` refuses to rewrite a settled job, and the reaper only requeues
 * `running` ones — so the older run cannot overwrite the check the newer one writes.
 */
async function supersedeRuns(
  deps: ApiDeps,
  store: RepoStore,
  input: PullRequestRunInput,
): Promise<RunRecord[]> {
  const ref = `refs/heads/${input.headRef}`;
  const superseded: RunRecord[] = [];

  for (const run of await store.runs.list()) {
    if (run.status !== "queued" && run.status !== "running") continue;
    const sameHead = run.event === "pull_request" && run.ref === ref;
    if (run.sha !== input.headSha && !sameHead) continue;

    const outcome = await cancelRun(store, {
      runId: run.id,
      now: deps.now(),
      reason: "superseded by a newer run for this pull request",
      publicUrl: deps.publicUrl,
    });
    if (outcome.kind === "cancelled") superseded.push(outcome.run);
  }

  return superseded;
}

/**
 * Queues a run of the pipeline at the pull request's head, superseding what it replaces.
 *
 * Nothing here claims to run untrusted code: this runs only for a head branch in the pull's
 * own repository — `src/policy/access.ts` grants access per repository — so the commit being
 * built is a commit this repository already stores, and the pipeline comes from that same
 * commit (D39). A head in another repository starts no run.
 *
 * Throws when the repository cannot be read, like the push trigger; the caller decides
 * whether the request that started this may fail (it may not).
 */
export async function startPullRequestRun(
  deps: ApiDeps,
  input: PullRequestRunInput,
): Promise<RunRecord | undefined> {
  const found = await loadPipelineAt(deps, input.repoKey, input.headSha);
  if (found.kind !== "parsed") {
    // A missing pipeline is the normal case; only a broken one is worth a line.
    if (found.kind === "invalid") {
      log.warn("not starting a run: the pipeline is not valid", {
        repo: input.repoKey,
        errors: found.errors.slice(0, 5),
      });
    }
    return undefined;
  }
  // The parser says what a `pull_request` run builds (D39); nothing means the pipeline does
  // not declare the event. Only `head` is accepted: a run that built the base tip would put
  // its check on a commit the merge gate never reads, which is the bug this replaces.
  if (found.pipeline.builds?.pull_request !== BUILD_TARGETS.pull_request) {
    log.info("not starting a run: the pipeline does not claim pull_request", {
      repo: input.repoKey,
      events: found.pipeline.events,
    });
    return undefined;
  }

  const store = deps.store.repo(input.repoKey);
  const superseded = await supersedeRuns(deps, store, input);
  if (superseded.length > 0) {
    log.info("superseded an older run for this pull request", {
      repo: input.repoKey,
      runs: superseded.map((run) => run.number),
    });
  }

  const run = await createRun(store, {
    repo: input.repoKey,
    sha: input.headSha,
    ref: `refs/heads/${input.headRef}`,
    event: "pull_request",
    pipeline: found.pipeline,
    createdBy: "pull_request",
    now: deps.now(),
  });

  // Written after creation because `createRun` is shared with pushes and a push has no other
  // end to name. `put` is a compare-and-set on the version `createRun` just wrote, so this is
  // the only write and no reader sees a pull request run without its base.
  const coordinates: PullRunCoordinates = {
    number: input.number,
    baseRef: input.baseRef,
    baseSha: input.baseSha,
  };
  await store.runs.put(
    { ...run, pull: coordinates, version: run.version + 1 } as RunRecord,
    run.version,
  );

  log.info("run queued for a pull request", { repo: input.repoKey, run: run.number });
  return run;
}

export function createPullRequestTrigger(
  deps: ApiDeps,
): (input: PullRequestRunInput) => Promise<void> {
  return async (input) => {
    try {
      await startPullRequestRun(deps, input);
    } catch (error) {
      // The pull request already exists, as a pushed commit has already landed: failing the
      // request would not undo either.
      log.warn("could not start a run for a pull request", {
        repo: input.repoKey,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  };
}
