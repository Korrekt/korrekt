import { config } from "../config";
import { createEnrouteClient } from "../enroute/api/client";
import { createRepositoryRegistry } from "../enroute/api/registry";
import { SchemaMismatchError, migrate } from "../store/migrate";
import { configuredObjectStore } from "../store/object-store";
import { EXPECTED_SCHEMA_VERSION } from "../store/schema";
import { rqliteDriver, waitForStore } from "../store/sql";
import { createSqlStore } from "../store/sql-store";
import { log } from "../lib/logger";
import { hostname } from "node:os";

/**
 * The process's one store, opened once and in the only order that works: wait for the
 * cluster, migrate, and only then open (a factory that gates on the schema version would
 * otherwise refuse the migration that makes the version correct).
 *
 * Importing this module is the bootstrap; it awaits the store, so nothing that follows can
 * serve a request against a half-open one.
 */

export const enroute = createEnrouteClient({ address: config.grpcAddress });
export const registry = createRepositoryRegistry(enroute);
export const storeDriver = rqliteDriver({ url: config.storeUrl });
// Compose may start this replica while the store is still electing its leader, and a
// rolling restart does the same. Wait; a store that never answers is still fatal.
await waitForStore(storeDriver);
// Migrations run before anything answers a request, and before the store gate is
// asked: `createSqlStore` refuses a schema mismatch, so on a fresh store it would
// refuse the very migration that fixes it.
try {
  const outcome = await migrate({
    driver: storeDriver,
    owner: `${hostname()}-${process.pid}`,
    now: Math.floor(Date.now() / 1000),
    expectedVersion: EXPECTED_SCHEMA_VERSION,
  });
  if (outcome.applied.length > 0) {
    log.info("store migrated", { version: outcome.version, applied: outcome.applied });
  }
} catch (error) {
  log.error("the store could not be migrated; refusing to serve", {
    ...(error instanceof SchemaMismatchError
      ? { expected: error.expected, found: error.found }
      : error instanceof Error
        ? { error: error.message }
        : { error: String(error) }),
  });
  process.exit(1);
}

// Only now may the store be opened: the factory gates on the schema version, so on a
// fresh store it would refuse the migration that makes the version correct.
export const objects = configuredObjectStore();
export const store = await createSqlStore({
  driver: storeDriver,
  now: () => Math.floor(Date.now() / 1000),
  dataDir: config.dataDir,
  objects,
});
// Best effort, and not on the boot path: an upload says so if the bucket is missing.
void objects.ensure?.();
