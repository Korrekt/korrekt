import { afterEach, describe, expect, test } from "bun:test";
import {
  MERGE_LEASE_KIND,
  acquireMergeLease,
  createMergeQueue,
} from "../../src/policy/merge-queue";
import { NOW, cleanup, sqlFixture } from "./fixtures";

afterEach(cleanup);

describe("merge queue leases", () => {
  test("a merge lease is exclusive and reclaimable after it expires", async () => {
    const { store } = await sqlFixture();
    const leases = store.leases;
    if (!leases) throw new Error("the SQL store must expose leases");
    const input = { leases, key: "acme/widgets", pullNumber: 7 };
    const first = await acquireMergeLease({ ...input, owner: "replica-a", now: () => NOW });
    expect(first?.attempts).toBe(1);

    // Another replica sees the lease held and does not start a second merge.
    expect(
      await acquireMergeLease({ ...input, owner: "replica-b", now: () => NOW }),
    ).toBeUndefined();
    expect(await first?.renew()).toBe(true);

    // Past the TTL the holder is presumed dead: the next replica claims the same row.
    const later = () => NOW + 121;
    const second = await acquireMergeLease({ ...input, owner: "replica-b", now: later });
    expect(second?.id).toBe(first?.id);
    expect(second?.attempts).toBe(2);
    expect(await first?.renew()).toBe(false);
    expect(await second?.release("done")).toBe(true);
    expect((await leases.list({ kind: MERGE_LEASE_KIND })).length).toBe(1);
  });

  test("one lease row names the entry, so a second replica cannot merge it", async () => {
    const { deps, store, pull, calls } = await sqlFixture();
    const leases = store.leases;
    if (!leases) throw new Error("the SQL store must expose leases");
    const queue = createMergeQueue({ deps, sweepSeconds: 0 });
    deps.mergeQueue = queue;

    // Another replica is already merging this pull request.
    const busy = await acquireMergeLease({
      leases,
      key: "acme/widgets",
      pullNumber: pull.number,
      owner: "replica-b",
      now: () => NOW,
    });
    expect(busy).toBeDefined();

    await queue.enqueue("acme/widgets", pull, { sub: "user-1", login: "octocat" });
    await Bun.sleep(30);
    expect((await queue.list("acme/widgets"))[0]?.state).toBe("queued");
    expect(calls()).toBe(0);

    // When that replica lets go, this one takes the entry and merges it exactly once.
    await busy?.release("done");
    queue.kick("acme/widgets");
    for (let attempt = 0; attempt < 100; attempt++) {
      await Bun.sleep(10);
      if ((await queue.list("acme/widgets"))[0]?.state === "merged") break;
    }

    const done = (await queue.list("acme/widgets"))[0];
    expect(done?.state).toBe("merged");
    expect(calls()).toBe(1);
    const rows = await leases.list({ kind: MERGE_LEASE_KIND });
    expect(rows.length).toBe(1);
    expect(rows[0]?.state).toBe("done");
    expect(rows[0]?.attempts).toBe(2);
    queue.stop();
  });
});
