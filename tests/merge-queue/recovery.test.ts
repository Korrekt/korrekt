import { afterEach, describe, expect, test } from "bun:test";
import {
  MERGE_LEASE_KIND,
  acquireMergeLease,
  createMergeQueue,
} from "../../src/policy/merge-queue";
import { NOW, HEAD, cleanup, sqlFixture } from "./fixtures";

afterEach(cleanup);

describe("a replica that died mid-merge", () => {
  test("its entry is picked up once its lease expires, not left merging", async () => {
    const { deps, store, pull, calls } = await sqlFixture();
    const leases = store.leases;
    if (!leases) throw new Error("the SQL store must expose leases");

    // The dead replica claimed the lease and recorded "merging", then stopped.
    const dead = await acquireMergeLease({
      leases,
      key: "acme/widgets",
      pullNumber: pull.number,
      owner: "dead-replica",
      now: () => NOW,
      ttlSeconds: 30,
    });
    expect(dead).toBeDefined();
    await store.repo("acme/widgets").mergeQueue.put(
      {
        id: String(pull.number),
        version: 1,
        pullNumber: pull.number,
        headSha: HEAD,
        baseRef: "main",
        enqueuedBy: { sub: "user-1", login: "octocat" },
        enqueuedAt: NOW,
        state: "merging",
        updatedAt: NOW,
      },
      0,
    );

    // A replacement replica starts after the TTL; it must not wait for a restart of the
    // dead one, and it must not merge on top of a merge that already landed.
    const queue = createMergeQueue({ deps, now: () => NOW + 200, sweepSeconds: 0 });
    deps.mergeQueue = queue;
    await queue.start();

    for (let attempt = 0; attempt < 100; attempt++) {
      await Bun.sleep(10);
      if ((await queue.list("acme/widgets"))[0]?.state === "merged") break;
    }

    expect((await queue.list("acme/widgets"))[0]?.state).toBe("merged");
    expect(calls()).toBe(1);
    const rows = await leases.list({ kind: MERGE_LEASE_KIND });
    expect(rows[0]?.attempts).toBe(2);
    expect(rows[0]?.state).toBe("done");
    queue.stop();
  });
});
