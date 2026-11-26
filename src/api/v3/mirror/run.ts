import { log } from "../../../lib/logger";
import type { MirrorRecord } from "../../../store/types";

import { fetchInto } from "./fetch";
import { runPushMirror } from "./push";
import { inFlight, recordRun } from "./state";
import { MAX_RECORDED_REFS, type MirrorDeps, type MirrorOutcome } from "./types";

/**
 * One fetch, from wherever it was asked for — the timer or the route (D44: the same code
 * path, so a manual run is never a different kind of run).
 *
 * A second attempt for the same repository while one is in flight is *skipped*, not queued:
 * the next tick is soon enough, and a queue of fetches fetching the same upstream would
 * only write the same refs twice.
 */
export async function runMirror(deps: MirrorDeps, key: string): Promise<MirrorOutcome> {
  const meta = await deps.store.repositories.get(key);
  const mirror = meta?.mirror;

  if (!mirror) {
    return { key, status: "not_configured", changes: [], rejected: [] };
  }
  if (inFlight.has(key)) {
    return { key, status: "busy", changes: [], rejected: [] };
  }
  if ((mirror.direction ?? "pull") === "push") {
    return runPushMirror(deps, key, mirror);
  }

  const fetchFromRemote = deps.enroute.fetchFromRemote;
  if (!fetchFromRemote) {
    const startedAt = deps.now();
    const error = "this Enroute client cannot fetch from a remote";
    await recordRun(deps.store, key, mirror.upstream, {
      startedAt,
      finishedAt: startedAt,
      changes: [],
      rejected: [],
      error,
    });
    return {
      key,
      status: "failed",
      changes: [],
      rejected: [],
      error,
      startedAt,
      finishedAt: startedAt,
    };
  }

  inFlight.add(key);
  const startedAt = deps.now();

  try {
    const fetched = await fetchInto(deps, {
      key,
      upstream: mirror.upstream,
      prefixes: mirror.prefixes,
      ...(mirror.credentials ? { credentials: mirror.credentials } : {}),
    });

    const { changes, rejected, defaultBranch, headMismatch } = fetched;

    const finishedAt = deps.now();
    const oversized = changes.length > MAX_RECORDED_REFS || rejected.length > MAX_RECORDED_REFS;
    await recordRun(deps.store, key, mirror.upstream, {
      startedAt,
      finishedAt,
      changes: changes.slice(0, MAX_RECORDED_REFS),
      rejected: rejected.slice(0, MAX_RECORDED_REFS),
      ...(oversized ? { truncated: true } : {}),
      // The refs landed, so this is not a failed call — but the repository cannot be cloned,
      // and D44 wants a broken mirror to look broken rather than current. The record's error
      // is where the settings page reads why, so it goes there with the refs that did land.
      ...(headMismatch ? { error: headMismatch } : {}),
    });

    if (headMismatch) {
      log.warn("mirror HEAD names a branch the fetch did not bring", {
        repo: key,
        upstream: mirror.upstream,
        error: headMismatch,
      });
    }

    if (rejected.length > 0) {
      log.warn("mirror left refs behind", {
        repo: key,
        upstream: mirror.upstream,
        rejected: rejected.length,
      });
    }

    return {
      key,
      status: "ok",
      changes,
      rejected,
      startedAt,
      finishedAt,
      ...(defaultBranch ? { defaultBranch } : {}),
    };
  } catch (error) {
    const finishedAt = deps.now();
    const message = error instanceof Error ? error.message : String(error);
    await recordRun(deps.store, key, mirror.upstream, {
      startedAt,
      finishedAt,
      changes: [],
      rejected: [],
      error: message,
    });
    // Recorded, and logged: a fetch that cannot reach its upstream is a broken mirror, and
    // it must not look like one that merely has not run yet.
    log.error("mirror fetch failed", { repo: key, upstream: mirror.upstream, error: message });
    return {
      key,
      status: "failed",
      changes: [],
      rejected: [],
      error: message,
      startedAt,
      finishedAt,
    };
  } finally {
    inFlight.delete(key);
  }
}

/**
 * The timer's pass: every mirror whose interval has elapsed, one at a time.
 *
 * Sequential rather than parallel: one upstream host should not receive N simultaneous
 * clones from us, and the store is written by one process in the order the runs finish.
 */
export async function runDueMirrors(deps: MirrorDeps): Promise<MirrorOutcome[]> {
  const now = deps.now();
  const outcomes: MirrorOutcome[] = [];

  for (const meta of await deps.store.repositories.list()) {
    const mirror = meta.mirror;
    if (!mirror || !isDue(mirror, now)) continue;
    outcomes.push(await runMirror(deps, meta.key));
  }

  return outcomes;
}

/**
 * A configured mirror is due immediately, so setting one and waiting a minute beats setting
 * one and guessing whether it works.
 */
export function isDue(mirror: MirrorRecord, now: number): boolean {
  return now >= (mirror.lastRun?.startedAt ?? 0) + mirror.intervalSeconds;
}
