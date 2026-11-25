/**
 * The high-availability drill (docs/admin/operations.md).
 *
 *   bun scripts/ha-drill.ts            # run, then tear the stack down
 *   bun scripts/ha-drill.ts --keep     # leave the stack running for inspection
 *   bun scripts/ha-drill.ts --json     # last line is a machine-readable summary
 *   bun scripts/ha-drill.ts --only webhook,schema   # re-run named steps on a live stack
 *
 * It brings up `compose.ha.yaml` (three app replicas behind one proxy, a three-node
 * store cluster behind the same proxy), then asserts the promises
 * docs/contributor/architecture.md makes:
 *
 *   1. concurrent requests are served by more than one replica;
 *   2. a token and a browser session minted on one replica are accepted by every replica;
 *   3. a merge-queue lease is held by one replica at a time and reclaimed after the TTL
 *      when the holder is killed;
 *   4. a webhook delivery is settled once when its replica is killed mid-flight;
 *   5. a snapshot can be restored into a fresh rqlite node and read back through the API;
 *   6. a replica whose store schema is ahead of its binary refuses to serve;
 *   7. the store's leader can be killed, a new one elected, and writes still land;
 *   8. a write issued during that election is never reported as successful and lost.
 *
 * Every wait is bounded. A failure throws with the step name and what was observed, so a
 * red run says which promise broke rather than "timed out".
 */

import { main } from "./ha-drill/main";

await main();
