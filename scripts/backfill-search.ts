/**
 * Re-derive the issue/pull search index (0070).
 *
 *   bun scripts/backfill-search.ts --dry-run
 *   bun scripts/backfill-search.ts
 *
 * Run it where the app runs (`docker compose exec -T app bun scripts/…`): the store
 * address comes from the environment, and on the compose network it is a service name
 * the host cannot reach.
 *
 * Migration 0007 already derives the index from the rows that existed when it ran, and
 * every issue, pull and comment write maintains its own fragments in the same
 * transaction. This script is the repair path: it runs the same derivation after the
 * index tables were truncated, a bug left them behind, or an operator wants to be sure.
 *
 * Idempotent: it clears the index and derives it again from `records`, which is the one
 * authority. The content tables and both FTS indexes are written in one batch, so a
 * reader never sees half an index.
 */

import { config } from "../src/config";
import { rebuildSearchIndex, countSearchIndex } from "../src/store/search-index";
import { rqliteDriver, waitForStore } from "../src/store/sql";

async function main(): Promise<void> {
  const dryRun = process.argv.slice(2).includes("--dry-run");
  // One request carries the whole derivation, which a real instance makes large. The
  // store client's default timeout is for a request path, not for a repair job.
  const driver = rqliteDriver({ url: config.storeUrl, timeoutMs: 15 * 60_000 });

  try {
    await waitForStore(driver);
    if (dryRun) {
      const counts = await countSearchIndex(driver);
      console.log(
        `would index ${counts.issues} issues, ${counts.pulls} pulls, ` +
          `${counts.comments} comments and ${counts.reviewComments} review comments`,
      );
      return;
    }

    const started = performance.now();
    const counts = await rebuildSearchIndex(driver);
    console.log(
      `indexed ${counts.issues} issues, ${counts.pulls} pulls, ` +
        `${counts.comments} comments and ${counts.reviewComments} review comments ` +
        `in ${Math.round(performance.now() - started)} ms`,
    );
  } finally {
    driver.close();
  }
}

await main();
