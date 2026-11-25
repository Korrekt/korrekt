import { afterEach, describe, expect, test } from "bun:test";
import { createWebhookQueue } from "../../src/webhooks/queue";
import type { WebhookDeliveryRecord } from "../../src/store/types";
import { NOW, cleanup, harness, job, failure, success } from "./fixtures";

afterEach(cleanup);

describe("the webhook queue (0025)", () => {
  test("a failed delivery is retried after its backoff and then succeeds", async () => {
    const { sql, store, clock } = await harness();
    const attempts: number[] = [];
    const deliveries: WebhookDeliveryRecord[] = [];

    const queue = createWebhookQueue({
      store,
      leases: sql.leases,
      now: () => clock.now,
      owner: "replica-a",
      maxAttempts: 4,
      baseDelaySeconds: 30,
      deliver: async (input) => {
        attempts.push(input.attempt);
        const record =
          attempts.length === 1 ? failure(503, { deliveryId: input.deliveryId }) : success();
        deliveries.push(record);
        return record;
      },
    });

    await queue.enqueue(job());

    const first = await queue.drain(5);
    expect(first).toEqual({ delivered: 0, retried: 1, failed: 0, dropped: 0 });
    expect(attempts).toEqual([1]);

    // The row is still held by this replica with a future expiry: that is the backoff.
    let [row] = await sql.leases.list({ kind: "webhook" });
    expect(row?.state).toBe("queued");
    expect(row?.attempts).toBe(1);
    expect(row?.leaseExpiresAt).toBe(NOW + 30);

    // A pass before the backoff elapsed must not claim it again.
    clock.now += 10;
    expect(await queue.drain(5)).toEqual({
      delivered: 0,
      retried: 0,
      failed: 0,
      dropped: 0,
    });
    expect(attempts).toEqual([1]);

    // A failed attempt reaped and claimed again would look like a crash; here the same
    // replica simply waits out its own lease.
    clock.now += 20;
    const second = await queue.drain(5);
    expect(second).toEqual({ delivered: 1, retried: 0, failed: 0, dropped: 0 });
    expect(attempts).toEqual([1, 2]);
    expect(deliveries).toHaveLength(2);

    [row] = await sql.leases.list({ kind: "webhook" });
    expect(row?.state).toBe("done");
    expect(row?.leaseOwner).toBeNull();
  });

  test("gives up after the attempt cap and leaves a failed row", async () => {
    const { sql, store, clock } = await harness();
    let calls = 0;

    const queue = createWebhookQueue({
      store,
      leases: sql.leases,
      now: () => clock.now,
      owner: "replica-a",
      maxAttempts: 3,
      baseDelaySeconds: 10,
      deliver: async () => {
        calls += 1;
        return failure(503);
      },
    });

    await queue.enqueue(job());
    for (let pass = 0; pass < 5; pass += 1) {
      await queue.drain(5);
      // Longer than any remaining backoff, so every loop is one more attempt.
      clock.now += 3600;
    }

    expect(calls).toBe(3);
    const [row] = await sql.leases.list({ kind: "webhook" });
    expect(row?.state).toBe("failed");
    expect(row?.attempts).toBe(3);
  });

  test("a permanent refusal is not retried", async () => {
    const { sql, store, clock } = await harness();
    let calls = 0;

    const queue = createWebhookQueue({
      store,
      leases: sql.leases,
      now: () => clock.now,
      owner: "replica-a",
      maxAttempts: 6,
      deliver: async () => {
        calls += 1;
        // A 404 is the receiver saying the request is wrong, not a service that is down.
        return failure(404);
      },
    });

    await queue.enqueue(job());
    expect(await queue.drain(5)).toEqual({
      delivered: 0,
      retried: 0,
      failed: 1,
      dropped: 0,
    });
    clock.now += 3600;
    await queue.drain(5);

    expect(calls).toBe(1);
    const [row] = await sql.leases.list({ kind: "webhook" });
    expect(row?.state).toBe("failed");
  });

  test("two replicas cannot both claim one delivery", async () => {
    const { sql, store, clock } = await harness();
    const sent: string[] = [];

    const build = (owner: string) =>
      createWebhookQueue({
        store,
        leases: sql.leases,
        now: () => clock.now,
        owner,
        deliver: async (input) => {
          sent.push(owner);
          return success();
        },
      });

    await build("replica-a").enqueue(job());

    const [a, b] = await Promise.all([build("replica-a").drain(1), build("replica-b").drain(1)]);

    expect(sent).toHaveLength(1);
    expect(a.delivered + b.delivered).toBe(1);
    expect(a.delivered === 1 ? b.delivered : a.delivered).toBe(0);
  });

  test("a stuck lease is reclaimed by the reaper after its owner stops renewing", async () => {
    const { sql, store, clock } = await harness();
    let calls = 0;

    const queue = createWebhookQueue({
      store,
      leases: sql.leases,
      now: () => clock.now,
      owner: "replica-a",
      leaseSeconds: 30,
      maxAttempts: 3,
      deliver: async () => {
        calls += 1;
        return success();
      },
    });

    await queue.enqueue(job());

    // A replica claims the row and dies: the lease is never renewed or released.
    const claimed = await sql.leases.claim({
      kind: "webhook",
      owner: "dead-replica",
      now: clock.now,
      ttlSeconds: 30,
    });
    expect(claimed).toBeDefined();
    expect(claimed?.leaseOwner).toBe("dead-replica");

    // Another replica drains before the TTL: nothing to do.
    clock.now += 10;
    expect(await queue.drain(1)).toEqual({
      delivered: 0,
      retried: 0,
      failed: 0,
      dropped: 0,
    });

    // Once the lease expires the reaper clears the dead owner and the row is claimable.
    clock.now += 21;
    expect(await queue.drain(1)).toEqual({
      delivered: 1,
      retried: 0,
      failed: 0,
      dropped: 0,
    });
    expect(calls).toBe(1);
    const [row] = await sql.leases.list({ kind: "webhook" });
    expect(row?.state).toBe("done");
    expect(row?.leaseOwner).toBeNull();
  });
});
