import { cleanUp } from "./cleanup";
import { current, json, step, steps, wanted } from "./config";
import { bringUp, proxySpreads } from "./steps-bringup";
import { everyReplicaAcceptsCredentials, seed } from "./steps-credentials";
import { storeLeaderFailover, writeDuringElection } from "./steps-failover";
import { mergeLeaseReclaimed } from "./steps-lease";
import { restoreIntoFreshCluster } from "./steps-restore";
import { schemaAheadRefuses } from "./steps-schema";
import { webhookSettledOnce } from "./steps-webhook";

export async function main(): Promise<void> {
  const began = performance.now();
  let failure: unknown;
  try {
    await step("bring up the HA stack", bringUp);
    if (wanted("concurrent requests")) {
      await step("concurrent requests reach more than one replica", proxySpreads);
    }
    const seedData = await seed();
    if (wanted("every replica")) {
      await step("every replica accepts the token and the session", () =>
        everyReplicaAcceptsCredentials(seedData),
      );
    }
    if (wanted("merge lease")) {
      await step("a dead holder's merge lease is reclaimed", mergeLeaseReclaimed);
    }
    if (wanted("webhook")) {
      await step("a killed replica's webhook is settled exactly once", () =>
        webhookSettledOnce(seedData),
      );
    }
    if (wanted("snapshot restores")) {
      await step("a snapshot restores into a fresh cluster", restoreIntoFreshCluster);
    }
    if (wanted("schema")) {
      await step("a replica behind the store schema refuses to serve", schemaAheadRefuses);
    }
    // Last, because a store node is restarted and put back: earlier steps deserve a whole
    // cluster, and a broken failover is easier to read when nothing after it can confuse it.
    if (wanted("failover")) {
      await step("the store's leader is lost and writes continue", () =>
        storeLeaderFailover(seedData),
      );
      await step("a write during the election is not silently lost", () =>
        writeDuringElection(seedData),
      );
    }
  } catch (error) {
    failure = error;
  } finally {
    try {
      await cleanUp();
    } catch (error) {
      if (!failure) failure = error;
    }
  }

  const elapsed = Math.round(performance.now() - began);
  if (failure) {
    const message = failure instanceof Error ? failure.message : String(failure);
    steps.push({ name: current, ok: false, detail: message });
    if (json) {
      console.log(JSON.stringify({ ok: false, elapsedMs: elapsed, steps }));
    } else {
      console.error(`\n✗ ${current}\n  ${message}`);
    }
    process.exit(1);
  }

  if (json) {
    console.log(JSON.stringify({ ok: true, elapsedMs: elapsed, steps }));
  } else {
    console.log(`\n✓ HA drill passed in ${(elapsed / 1000).toFixed(1)}s`);
  }
}
