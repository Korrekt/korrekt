import type { Store } from "../../store/types";

/**
 * A repository's health over the window, drawn as a ribbon (0106).
 *
 * Health is not an event and must never be drawn as one: a check that failed is a *state*
 * the repository was in during a stretch of time, not something that happened at a moment.
 * So it is a ribbon of equal slices — passed, failed, nothing ran — and it lives in its own
 * column with its own words, never on the event axis.
 */
export type Slice = "ok" | "bad" | "none";

export interface HealthRow {
  repo: string;
  /** Oldest slice first, so the ribbon reads like the axis above it. */
  slices: Slice[];
  /** A sentence: "passing", "failing 2 h", "nothing ran". */
  word: string;
  /** How many checks failed inside the window. */
  failed: number;
}

/** Slices per ribbon. One per hour of a day reads as a day; other windows keep the count. */
const SLICES = 24;

export async function repoHealth(
  store: Store,
  repos: string[],
  opts: { now: number; since: number },
): Promise<HealthRow[]> {
  const span = Math.max(1, opts.now - opts.since);
  const step = span / SLICES;

  // Parallel for the same reason the events are (0106): one wait per repository, not one
  // wait per repository added to the one before it.
  return Promise.all(
    repos.map(async (repo) => {
      const runs = (await store.repo(repo).checkRuns.list()).filter(
        (run) => run.completedAt !== undefined,
      );
      const slices: Slice[] = Array.from({ length: SLICES }, () => "none");
      let failed = 0;
      let lastFailure: number | undefined;

      for (const run of runs) {
        const at = run.completedAt ?? run.startedAt;
        if (at === undefined || at < opts.since || at > opts.now) continue;
        const index = Math.min(SLICES - 1, Math.floor((at - opts.since) / step));
        const bad = run.conclusion === "failure" || run.conclusion === "timed_out";
        // A failure wins its slice: a slice that saw both a pass and a failure is a slice
        // where something did not work, and the ribbon is read for trouble.
        if (bad) {
          slices[index] = "bad";
          failed += 1;
          if (lastFailure === undefined || at > lastFailure) lastFailure = at;
        } else if (slices[index] === "none") {
          slices[index] = "ok";
        }
      }

      const word =
        failed > 0
          ? `failing${lastFailure === undefined ? "" : ` ${ago(opts.now - lastFailure)}`}`
          : slices.some((slice) => slice === "ok")
            ? "passing"
            : "nothing ran";
      return { repo, slices, word, failed };
    }),
  );
}

function ago(seconds: number): string {
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.round(minutes / 60);
  return hours < 48 ? `${hours} h` : `${Math.round(hours / 24)} d`;
}
