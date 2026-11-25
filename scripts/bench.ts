/**
 * Measure Korrekt at the volume a real import produces, before deciding whether search
 * needs an index (0007's ">100k records in one table" trigger, 0023's open trade).
 *
 *   bun scripts/bench.ts
 *   bun scripts/bench.ts --issues 20000 --iterations 5
 *   bun scripts/bench.ts --only issue-search,repos --json
 *
 * The application is created in this process with `createApp` over the same
 * `bun:sqlite` driver the tests use, so the numbers describe the real routes without a
 * container, a cluster or Enroute. The seeded database lives in a fresh temporary
 * directory and is removed on exit unless `--keep` is given, so two runs cannot share
 * pages and a rerun starts from the same fixture.
 *
 * Seeding writes the same rows `SqlCollection.put` writes (a `records` row plus, for the
 * kinds FTS5 indexes, a `search` row) and rebuilds `search_fts` once at the end. It does
 * not exercise the write path: this measures reads at volume, not insertion throughput.
 */

import { main } from "./bench/main";

await main();
