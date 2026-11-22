/**
 * Starting a run from a push, and from a pull request.
 *
 * `post_receive` is best effort and already happened: the objects are stored and the refs
 * moved. A pipeline that cannot be read, parsed or queued must therefore never fail the
 * push — it is logged and the push stands. That is the opposite of the hook's own rule
 * (fail closed), and deliberately so: there is nothing left to refuse.
 *
 * A pull request run is the same promise for the other event that most pipelines declare.
 * It builds the *proposed head* — the commit the reviewer is reading, and the commit the
 * merge would take — so the check that gates the merge lands on the commit the merge would
 * otherwise skip (D38).
 */

import { computePullStats, type ApiDeps } from "../api/v3/helpers";
import { dismissOnPush } from "../policy/approval-rules";
import { log } from "../lib/logger";
import type { PullStats, RepoStore, RunRecord } from "../store/types";
import { BUILD_TARGETS } from "./config";
import { cancelRun, createRun } from "./queue";
import { loadPipelineAt } from "./source";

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
