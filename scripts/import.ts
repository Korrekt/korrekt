/**
 * Import a Forgejo/Gitea/GitHub repository into Korrekt (0068).
 *
 *   bun scripts/import.ts --from https://git.example.com \
 *     --token "$TOKEN" --repository acme/widgets --users authors.json --dry-run
 *
 * Run it where the app runs (`docker compose exec -T app bun scripts/import.ts …`): the
 * store address comes from the environment, and on the compose network it is a service
 * name the host cannot reach.
 *
 * The first run should be `--dry-run`. It writes nothing and prints the authors that have
 * no entry in the map; without those entries the records they wrote cannot be imported
 * without guessing who they are, and guessing is exactly what 0068 forbids.
 */

import { config } from "../src/config";
import { configuredObjectStore } from "../src/store/object-store";
import { createEnrouteClient } from "../src/enroute/api/client";
import { AuthorMapError, loadAuthorMap, type AuthorMap } from "../src/import/authors";
import { createImportLedger } from "../src/import/ledger";
import { runImport } from "../src/import/run";
import { createSourceClient, SourceError } from "../src/import/source";
import { EXPECTED_SCHEMA_VERSION } from "../src/store/schema";
import { loadMigrations, migrate } from "../src/store/migrate";
import { rqliteDriver, waitForStore } from "../src/store/sql";
import { createSqlStore } from "../src/store/sql-store";
import { HelpRequested, UsageError, parseImportArgs, type ImportArgs } from "./importer/args";
import { formatReport } from "./importer/report";

export { HelpRequested, UsageError, parseImportArgs, type ImportArgs } from "./importer/args";
export { formatReport } from "./importer/report";

async function main(): Promise<void> {
  const args = parseImportArgs(process.argv.slice(2));
  const token = args.token ?? process.env.KORREKT_IMPORT_TOKEN;
  if (!token) throw new UsageError("--token is required (or set KORREKT_IMPORT_TOKEN)");

  let authors: AuthorMap = new Map();
  if (args.users) authors = await loadAuthorMap(args.users);

  const source = createSourceClient({
    from: args.from,
    token,
    repository: args.repository,
  });
  const enroute = createEnrouteClient({ address: config.grpcAddress });
  const driver = rqliteDriver({ url: config.storeUrl });
  const now = () => Math.floor(Date.now() / 1000);

  try {
    await waitForStore(driver);
    await migrate({
      driver,
      owner: `import-${process.pid}`,
      now: now(),
      expectedVersion: EXPECTED_SCHEMA_VERSION,
      migrations: loadMigrations(),
    });
    const store = await createSqlStore({
      driver,
      now,
      dataDir: config.dataDir,
      objects: configuredObjectStore(),
      expectedVersion: EXPECTED_SCHEMA_VERSION,
    });

    try {
      const report = await runImport({
        source,
        store,
        ledger: createImportLedger(driver),
        enroute,
        authors,
        ...(args.owner ? { owner: args.owner } : {}),
        ...(args.createOwner ? { createOwner: true } : {}),
        ...(args.ownerAdmin ? { ownerAdmin: args.ownerAdmin } : {}),
        dryRun: args.dryRun,
        now,
        gitCredentials: { username: args.gitUser ?? "x-access-token", password: token },
      });
      console.log(formatReport(report).join("\n"));
      if (report.failures.length > 0) process.exitCode = 1;
    } finally {
      await store.close();
    }
  } finally {
    enroute.close();
  }
}

if (import.meta.main) {
  try {
    await main();
  } catch (error) {
    if (error instanceof HelpRequested) {
      console.log(error.message);
      process.exitCode = 0;
    } else if (error instanceof UsageError) {
      console.error(error.message);
      process.exitCode = 2;
    } else if (error instanceof SourceError || error instanceof AuthorMapError) {
      console.error(error.message);
      process.exitCode = 1;
    } else if (error instanceof Error) {
      // An operator-facing CLI reports the message; a stack trace here is noise for the
      // person running it and hides the sentence that says what to fix.
      console.error(error.message);
      process.exitCode = 1;
    } else {
      throw error;
    }
  }
}
