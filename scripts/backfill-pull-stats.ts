/**
 * Measure every pull request's size, once, for records written before sizes were stored.
 *
 *   bun scripts/backfill-pull-stats.ts --dry-run
 *   bun scripts/backfill-pull-stats.ts
 *
 * Run it where the app runs (`docker compose exec -T app bun scripts/…`): the store address
 * comes from the environment, and on the compose network it is a service name the host
 * cannot reach.
 *
 * Since sizes are written when a head moves, a record only lacks `stats` when it predates
 * that behaviour or its head moved while the measurement failed. The lazy fill on a
 * single-pull read still repairs them one at a time, but a list answers from the store
 * alone: until somebody opens the pull, every row says "not measured". This walks them all.
 *
 * Idempotent: a record whose `stats` already describe its head/base is left untouched, so
 * a second run writes nothing. It talks to the same store and Enroute the application
 * does, and it is safe to run while a replica serves — every write is a compare-and-set.
 */

import { config } from "../src/config";
import { createEnrouteClient } from "../src/enroute/api/client";
import { computePullStats, storePullStats } from "../src/api/v3/helpers";
import { rqliteDriver, waitForStore } from "../src/store/sql";
import { createSqlStore } from "../src/store/sql-store";
import type { PullRecord } from "../src/store/types";

/** What one pull request needs from the backfill. */
export type StatsDecision = "current" | "missing" | "stale" | "uncounted" | "unmeasurable";

/**
 * The decision for one pull request, exported because it is the whole of the script's
 * judgement and a test can call it without a store, a cluster or a process.
 *
 * `unmeasurable` is not an error: a head in another repository has no diff this
 * repository can read, and no number should be invented for it.
 *
 * `uncounted` covers the record written before commit counts existed: its sizes describe
 * these tips, but `commits` is absent. It is measured again rather than left at null.
 */
export function statsDecision(pull: PullRecord, repoKey: string): StatsDecision {
  if (pull.headRepo !== undefined && pull.headRepo !== repoKey) return "unmeasurable";
  if (pull.stats === undefined) return "missing";
  if (pull.stats.headSha !== pull.headSha || pull.stats.baseSha !== pull.baseSha) return "stale";
  if (pull.stats.commits === undefined) return "uncounted";
  return "current";
}

interface Tally {
  pulls: number;
  measured: number;
  unchanged: number;
  stale: number;
  uncounted: number;
  unmeasurable: number;
  failed: number;
}

function emptyTally(): Tally {
  return {
    pulls: 0,
    measured: 0,
    unchanged: 0,
    stale: 0,
    uncounted: 0,
    unmeasurable: 0,
    failed: 0,
  };
}

function summarise(repoKey: string, tally: Tally, dryRun: boolean): string {
  const verb = dryRun ? "would measure" : "measured";
  return (
    `${repoKey}: ${tally.pulls} pull${tally.pulls === 1 ? "" : "s"}, ` +
    `${verb} ${tally.measured}, ` +
    `${tally.unchanged} unchanged, ${tally.stale} stale, ${tally.uncounted} uncounted, ` +
    `${tally.unmeasurable} unmeasurable, ${tally.failed} failed`
  );
}

async function main(): Promise<void> {
  const dryRun = process.argv.slice(2).includes("--dry-run");
  const now = () => Math.floor(Date.now() / 1000);

  const enroute = createEnrouteClient({ address: config.grpcAddress });
  const driver = rqliteDriver({ url: config.storeUrl });

  try {
    await waitForStore(driver);
    const store = await createSqlStore({ driver, now, dataDir: config.dataDir });
    const total = emptyTally();

    try {
      for (const meta of await store.repositories.list()) {
        const repo = store.repo(meta.key);
        const tally = emptyTally();

        for (const pull of await repo.pulls.list()) {
          tally.pulls++;
          const decision = statsDecision(pull, meta.key);
          if (decision === "current") {
            tally.unchanged++;
            continue;
          }
          if (decision === "unmeasurable") {
            tally.unmeasurable++;
            continue;
          }
          if (decision === "stale") tally.stale++;
          if (decision === "uncounted") tally.uncounted++;

          const stats = await computePullStats(enroute, meta.key, pull);
          if (!stats) {
            // Reported, never zeroed: an Enroute failure is not "no changes".
            tally.failed++;
            continue;
          }
          tally.measured++;
          if (dryRun) continue;

          // False means the head moved under us after the diff; the next run or the next
          // single-pull read measures the head that now stands.
          if (!(await storePullStats(repo, pull.number, stats))) tally.failed++;
        }

        for (const key of Object.keys(tally) as Array<keyof Tally>) total[key] += tally[key];
        console.log(summarise(meta.key, tally, dryRun));
      }

      console.log(summarise("total", total, dryRun));
    } finally {
      await store.close();
    }
  } finally {
    enroute.close();
  }
}

if (import.meta.main) await main();
