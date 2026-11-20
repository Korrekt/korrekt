/**
 * Starting a run from a push.
 *
 * `post_receive` is best effort and already happened: the objects are stored and the refs
 * moved. A pipeline that cannot be read, parsed or queued must therefore never fail the
 * push — it is logged and the push stands. That is the opposite of the hook's own rule
 * (fail closed), and deliberately so: there is nothing left to refuse.
 */

import type { ApiDeps } from "../api/v3/helpers";
import { log } from "../lib/logger";
import { createRun } from "./queue";
import { loadPipelineAt } from "./source";

export interface PushTriggerInput {
  repoKey: string;
  ref: string;
  /** The new tip. A deleted ref has none and is never a run. */
  after?: string;
}

export function createPushTrigger(deps: ApiDeps): (input: PushTriggerInput) => Promise<void> {
  return async (input) => {
    if (!input.after || !input.ref.startsWith("refs/heads/")) return;

    try {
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

      const store = deps.store.repo(input.repoKey);
      const run = createRun(store, {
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
