import { mkdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { cpus, totalmem, type } from "node:os";
import { join } from "node:path";
import { mkdtempSync } from "node:fs";
import { createApp } from "../../src/app";
import type { ApiDeps } from "../../src/api/v3/helpers";
import { EXPECTED_SCHEMA_VERSION } from "../../src/store/schema";
import { sqliteDriver } from "../../src/store/sql";
import { createSqlStore, type SqlStore } from "../../src/store/sql-store";

import { BIG, NOW } from "./constants";
import { fakeEnroute, registryOf } from "./enroute";
import { seed } from "./fixture";
import {
  TOKEN_SECRET,
  measure,
  request,
  round,
  type Result,
  type Scenario,
  unlimitedUsage,
} from "./measure";
import { parseArgs } from "./options";
import { printTable } from "./report";

export async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2));
  const directory = options.dir ?? mkdtempSync(join(tmpdir(), "korrekt-bench-"));
  mkdirSync(directory, { recursive: true });
  const databasePath = join(directory, "bench.sqlite");
  if (options.dir) {
    // `--dir` names a place to put the fixture, not a database to add to: a second run
    // must start from the same rows as the first, not collide with them.
    for (const suffix of ["", "-wal", "-shm"]) rmSync(databasePath + suffix, { force: true });
  }

  const driver = sqliteDriver(databasePath);
  let store: SqlStore | undefined;
  try {
    await seed(driver, options);
    store = await createSqlStore({
      driver,
      now: () => NOW,
      expectedVersion: EXPECTED_SCHEMA_VERSION,
      dataDir: directory,
    });

    const keys = Array.from({ length: options.repos - 1 }, (_, index) => {
      return `acme/repo-${String(index + 1).padStart(4, "0")}`;
    });
    keys.push(BIG);

    const deps: ApiDeps = {
      enroute: fakeEnroute(keys),
      store,
      registry: registryOf(keys),
      publicUrl: "http://github.localhost",
      apiBaseUrl: "http://github.localhost/api/v3",
      ghesVersion: "3.13.0",
      tokenSecret: TOKEN_SECRET,
      now: () => NOW,
      // The budget is measured by its own tests. With the fixture's frozen clock a fixed
      // window never rolls, so 0069's thirty-a-minute search bucket would refuse the
      // thirty-first search sample and the run would stop with a 429 that says nothing
      // about the route being measured.
      usage: unlimitedUsage(),
    };

    const app = createApp({
      hooksUrl: "http://app:3000/api/enroute/hooks",
      getHookPublicKey: () => undefined,
      now: () => NOW,
      authorize: { tokenSecret: TOKEN_SECRET },
      api: { deps, apiHost: "api.github.localhost", publicUrl: "http://github.localhost" },
    });

    const big = store.repo(BIG);
    const scenarios: Scenario[] = [
      {
        name: "issue-list",
        run: request(app, `/api/v3/repos/${BIG}/issues?state=all&per_page=100&page=1`),
      },
      {
        name: "issue-list-deep",
        run: request(app, `/api/v3/repos/${BIG}/issues?state=all&per_page=100&page=1000`),
      },
      {
        name: "issue-search",
        run: request(app, `/api/v3/search/issues?q=needle+repo:${BIG}&per_page=30`),
      },
      {
        name: "code-search",
        run: request(app, "/api/v3/search/code?q=needle"),
      },
      {
        name: "commit-search",
        run: request(app, "/api/v3/search/commits?q=needle"),
      },
      {
        name: "notifications",
        run: request(app, "/api/v3/notifications?per_page=50"),
      },
      {
        name: "repos",
        run: request(app, "/api/v3/repositories?per_page=100"),
      },
      {
        name: "projection-load",
        // The SQL store has no projection (0007). This is the read the old projection
        // would have answered from memory — the whole review state of the big repository
        // — which is exactly what the scanning search pays on every request.
        cold: true,
        run: async () => {
          const issues = await big.issues.list();
          const comments = await big.comments.list();
          const pulls = await big.pulls.list();
          return {
            status: 200,
            detail: `${issues.length + comments.length + pulls.length} records decoded`,
          };
        },
      },
    ];

    const chosen = options.only
      ? scenarios.filter((scenario) => options.only?.has(scenario.name))
      : scenarios;
    if (chosen.length === 0) {
      throw new Error(`no scenario matched --only ${[...(options.only ?? [])].join(",")}`);
    }

    const results: Result[] = [];
    for (const scenario of chosen) {
      const result = await measure(scenario, options);
      results.push(result);
      if (!options.json) {
        console.error(`  ${scenario.name}: ${result.n} sample(s), p95 ${round(result.p95)} ms`);
      }
    }

    const sqlite = await driver.query<{ version: string }>("SELECT sqlite_version() AS version");
    const sqliteVersion = sqlite[0]?.version ?? "unknown";
    const fixture =
      `${options.repos.toLocaleString("en-US")} repositories, ` +
      `${options.issues.toLocaleString("en-US")} issues in ${BIG}, ` +
      `${options.comments.toLocaleString("en-US")} comments, ` +
      `${options.pulls.toLocaleString("en-US")} pulls, ` +
      `${options.notifications.toLocaleString("en-US")} notifications`;

    if (options.json) {
      console.log(
        JSON.stringify(
          {
            generatedAt: new Date().toISOString(),
            machine: {
              platform: type(),
              arch: process.arch,
              cpu: cpus()[0]?.model ?? "unknown",
              cpus: cpus().length,
              memoryGiB: Math.round((totalmem() / 1024 ** 3) * 10) / 10,
            },
            runtime: { bun: Bun.version, sqlite: sqliteVersion, driver: "bun:sqlite" },
            fixture: {
              repositories: options.repos,
              issues: options.issues,
              comments: options.comments,
              pulls: options.pulls,
              notifications: options.notifications,
            },
            iterations: options.iterations,
            warmup: options.warmup,
            scenarios: results.map((result) => ({
              name: result.name,
              n: result.n,
              limited: result.limited,
              p50: round(result.p50),
              p95: round(result.p95),
              p99: round(result.p99),
              max: round(result.max),
              detail: result.detail,
              cold: result.cold,
            })),
          },
          null,
          2,
        ),
      );
    } else {
      printTable(results, fixture, sqliteVersion, options);
    }

    if (options.keep) {
      console.error(`database kept at ${databasePath} (${statSync(databasePath).size} bytes)`);
    }
  } finally {
    store?.close();
    driver.close();
    if (!options.keep && !options.dir) rmSync(directory, { recursive: true, force: true });
  }
}
