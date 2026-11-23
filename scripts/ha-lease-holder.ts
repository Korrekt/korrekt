/**
 * A process that holds a merge-queue lease, for the HA drill.
 *
 *   bun scripts/ha-lease-holder.ts --key drill/demo --pull 1 --owner replica-a [--hold] [--ttl 30]
 *
 * It acquires the lease through the same `acquireMergeLease` the merge queue uses, prints
 * one line of JSON, and — with `--hold` — waits to be killed. The drill runs it on one
 * replica, SIGKILLs that replica, and runs it again on another to prove the row is
 * reclaimed after the TTL rather than executed by both.
 *
 * Without `--hold` it releases the lease and exits, so a contender that finds the lease
 * taken answers `{"claimed":false}` and changes nothing.
 */

import { leasesOf } from "../src/delivery/lease";
import { config } from "../src/config";
import { acquireMergeLease } from "../src/policy/merge-queue";
import { rqliteDriver, waitForStore } from "../src/store/sql";
import { createSqlStore } from "../src/store/sql-store";

const args = process.argv.slice(2);
const flag = (name: string, fallback?: string): string | undefined => {
  const index = args.indexOf(`--${name}`);
  return index === -1 ? fallback : args[index + 1];
};

const key = flag("key");
const pull = Number(flag("pull"));
const owner = flag("owner");
const hold = args.includes("--hold");
const ttl = Number(flag("ttl", "30"));

if (!key || !Number.isInteger(pull) || !owner) {
  console.error(
    "usage: bun scripts/ha-lease-holder.ts --key OWNER/REPO --pull N --owner NAME [--ttl 30] [--hold]",
  );
  process.exit(1);
}

const now = () => Math.floor(Date.now() / 1000);
const driver = rqliteDriver({ url: config.storeUrl });
let store: Awaited<ReturnType<typeof createSqlStore>> | undefined;
try {
  await waitForStore(driver);
  store = await createSqlStore({ driver, now, dataDir: config.dataDir });
  const leases = leasesOf(store);
  if (!leases) throw new Error("this store has no lease table");

  const handle = await acquireMergeLease({
    leases,
    key,
    pullNumber: pull,
    owner,
    now,
    ttlSeconds: ttl,
  });
  if (!handle) {
    console.log(JSON.stringify({ claimed: false }));
    process.exit(0);
  }

  console.log(JSON.stringify({ claimed: true, id: handle.id, attempts: handle.attempts, owner }));
  if (hold) {
    // Killed, not asked to stop: the drill is measuring what a dead holder leaves behind.
    await new Promise(() => {});
  }

  const released = await handle.release("done");
  console.log(JSON.stringify({ released, id: handle.id }));
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
} finally {
  await store?.close();
  driver.close();
}
