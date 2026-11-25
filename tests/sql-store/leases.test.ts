import { afterEach, describe, expect, test } from "bun:test";
import { NOW, cleanup, harness } from "./fixtures";

afterEach(cleanup);

describe("leases", () => {
  test("a claim is exclusive, expires and is reclaimable", async () => {
    const { store } = await harness();
    const lease = await store.leases.enqueue({
      kind: "merge",
      payload: JSON.stringify({ pull: 1 }),
      now: NOW,
    });

    const first = await store.leases.claim({
      kind: "merge",
      owner: "replica-a",
      now: NOW,
      ttlSeconds: 30,
    });
    expect(first?.id).toBe(lease.id);
    expect(first?.leaseOwner).toBe("replica-a");
    expect(first?.attempts).toBe(1);

    // The lease is held, so a second replica gets nothing rather than the same entry.
    expect(
      await store.leases.claim({ kind: "merge", owner: "replica-b", now: NOW, ttlSeconds: 30 }),
    ).toBeUndefined();
    expect(await store.leases.renew(lease.id, "replica-b", { now: NOW + 1, ttlSeconds: 30 })).toBe(
      false,
    );
    expect(await store.leases.renew(lease.id, "replica-a", { now: NOW + 10, ttlSeconds: 30 })).toBe(
      true,
    );

    expect(await store.leases.reap({ now: NOW + 100 })).toBe(1);
    const reclaimed = await store.leases.claim({
      kind: "merge",
      owner: "replica-b",
      now: NOW + 100,
      ttlSeconds: 30,
    });
    expect(reclaimed?.id).toBe(lease.id);
    expect(reclaimed?.attempts).toBe(2);

    expect(
      await store.leases.release(lease.id, "replica-b", { now: NOW + 101, state: "done" }),
    ).toBe(true);
    const released = await store.leases.get(lease.id);
    expect(released?.leaseOwner).toBeNull();
    expect(released?.state).toBe("done");
  });

  test("a named claim is exclusive to that row and survives another row's claim", async () => {
    const { store } = await harness();
    const named = await store.leases.enqueue({
      id: "merge_acme",
      kind: "merge",
      scope: "acme/widgets",
      payload: JSON.stringify({ pull: 7 }),
      now: NOW,
    });
    await store.leases.enqueue({
      kind: "merge",
      scope: "acme/widgets",
      payload: JSON.stringify({ pull: 8 }),
      now: NOW,
    });

    // Claiming by id must not pick up somebody else's row just because it is older.
    const mine = await store.leases.claimById(named.id, {
      owner: "replica-a",
      now: NOW,
      ttlSeconds: 30,
    });
    expect(mine?.id).toBe(named.id);
    expect(mine?.attempts).toBe(1);
    expect(
      await store.leases.claimById(named.id, { owner: "replica-b", now: NOW, ttlSeconds: 30 }),
    ).toBeUndefined();

    // Expiry is what lets the next replica take it, on the same row.
    expect(
      await store.leases.claimById(named.id, { owner: "replica-b", now: NOW + 31, ttlSeconds: 30 }),
    ).toMatchObject({ id: named.id, attempts: 2, leaseOwner: "replica-b" });

    // A named claim can also ask for a state, so a settled row is not re-executed even
    // once its lease has expired.
    expect(
      await store.leases.release(named.id, "replica-b", { state: "done", now: NOW + 32 }),
    ).toBe(true);
    expect(
      await store.leases.claimById(named.id, {
        owner: "replica-a",
        now: NOW + 100,
        state: "queued",
      }),
    ).toBeUndefined();
  });
});
