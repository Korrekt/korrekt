import { afterEach, describe, expect, test } from "bun:test";

import { createWebhookDispatcher } from "../src/webhooks/deliver";
import { createWebhookQueue, type WebhookJob } from "../src/webhooks/queue";
import { createSqlStore, type SqlStore } from "../src/store/sql-store";
import { sqliteDriver } from "../src/store/sql";
import { loadMigrations, migrate } from "../src/store/migrate";
import { EXPECTED_SCHEMA_VERSION } from "../src/store/schema";
import type { Store, WebhookDeliveryRecord } from "../src/store/types";

const NOW = 1_700_000_000;
const SESSION_SECRET = "delivery-test-secret";
const REPO = "acme/widgets";

const closers: Array<() => void> = [];
const servers: Array<{ stop(force?: boolean): void }> = [];

afterEach(() => {
  for (const server of servers.splice(0)) server.stop(true);
  for (const close of closers.splice(0)) close();
});

interface Harness {
  sql: SqlStore;
  store: Store;
  clock: { now: number };
}

async function harness(): Promise<Harness> {
  const driver = sqliteDriver();
  await migrate({
    driver,
    owner: "webhook-queue-test",
    now: NOW,
    expectedVersion: EXPECTED_SCHEMA_VERSION,
    migrations: loadMigrations(),
    waitMs: 100,
  });

  const clock = { now: NOW };
  const sql = await createSqlStore({ driver, now: () => clock.now });
  closers.push(() => sql.close());

  await sql.repositories.put(
    {
      id: REPO,
      key: REPO,
      description: "",
      private: false,
      archived: false,
      defaultBranch: "main",
      createdAt: NOW,
      updatedAt: NOW,
      createdBy: { sub: "user-1", login: "octocat" },
      version: 1,
    },
    0,
  );

  // A hook the queue can resolve. The dispatcher is exercised separately; the queue must
  // still refuse to deliver for a hook that was deleted or paused.
  await sql.repo(REPO).webhooks.put(
    {
      id: "1",
      url: "http://127.0.0.1:1/hook",
      events: ["push"],
      active: true,
      secretCiphertext: "",
      createdAt: NOW,
      updatedAt: NOW,
      version: 1,
    },
    0,
  );

  // The application passes a SqlStore where a Store is expected; proving it here keeps
  // the queue's runtime lease discovery honest.
  const store: Store = sql as unknown as Store;
  return { sql, store, clock };
}

function job(overrides: Partial<WebhookJob> = {}): WebhookJob {
  return {
    deliveryId: "delivery-1",
    repo: REPO,
    webhookId: "1",
    event: "push",
    data: { ref: "refs/heads/main" },
    ...overrides,
  };
}

function failure(
  status: number,
  extra: Partial<WebhookDeliveryRecord> = {},
): WebhookDeliveryRecord {
  return {
    id: `attempt-${status}`,
    webhookId: "1",
    event: "push",
    status,
    ok: false,
    durationMs: 1,
    requestBody: "{}",
    responseBody: "",
    createdAt: NOW,
    version: 1,
    ...extra,
  };
}

function success(): WebhookDeliveryRecord {
  return { ...failure(202), ok: true, id: "attempt-ok" };
}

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

describe("webhook delivery through the queue", () => {
  test("signs the exact bytes and keeps the delivery GUID across a retry", async () => {
    const { sql, store, clock } = await harness();
    const bodies: string[] = [];
    const guid: string[] = [];
    const signatures: string[] = [];
    let requests = 0;

    const server = Bun.serve({
      port: 0,
      fetch: async (request) => {
        requests += 1;
        bodies.push(await request.text());
        guid.push(request.headers.get("x-github-delivery") ?? "");
        signatures.push(request.headers.get("x-hub-signature-256") ?? "");
        return new Response("", { status: requests === 1 ? 503 : 202 });
      },
    });
    servers.push(server);

    const webhooks = createWebhookDispatcher({
      store,
      publicUrl: "http://github.localhost",
      secretKey: SESSION_SECRET,
      allowPrivate: true,
      now: () => clock.now,
      queueIntervalSeconds: 0,
      baseDelaySeconds: 30,
      maxAttempts: 3,
    });
    const secret = (await webhooks.sealSecret("s3cret"))!;
    await sql.repo(REPO).webhooks.put(
      {
        id: "sign",
        url: `http://127.0.0.1:${server.port}/hook`,
        events: ["push"],
        active: true,
        secretCiphertext: secret,
        createdAt: NOW,
        updatedAt: NOW,
        version: 1,
      },
      0,
    );

    // Through `emit`, which is the path a route uses. The body is rendered once when the
    // delivery is queued, so changing the repository between attempts must not change it.
    webhooks.emit({ repo: REPO, event: "push", data: { ref: "refs/heads/main" } });
    // Wait until the first attempt has settled, including its backoff, so the clock is not
    // advanced while the auto-drain is still deciding when the retry is due.
    for (let wait = 0; wait < 200; wait += 1) {
      const row = (await sql.leases.list({ kind: "webhook" })).find(
        (entry) => JSON.parse(entry.payload).webhookId === "sign",
      );
      if (row && row.attempts === 1 && row.leaseExpiresAt === NOW + 30) break;
      await Bun.sleep(10);
    }
    expect(requests).toBe(1);

    const metadata = (await sql.repositories.get(REPO))!;
    await sql.repositories.put(
      {
        ...metadata,
        description: "changed while the delivery was retrying",
        version: metadata.version + 1,
      },
      metadata.version,
    );

    clock.now += 30;
    for (let pass = 0; pass < 5; pass += 1) {
      await webhooks.drain(1);
      const deliveries = await sql.repo(REPO).webhookDeliveries.list();
      if (deliveries.some((entry) => entry.ok)) break;
      await Bun.sleep(5);
    }

    expect(requests).toBe(2);
    expect(bodies[0]).toBe(bodies[1]);
    expect(guid[0]).toBe(guid[1]);
    expect(guid[0]).not.toBe("");
    for (const [index, body] of bodies.entries()) {
      const expected = new Bun.CryptoHasher("sha256", "s3cret").update(body!).digest("hex");
      expect(signatures[index]).toBe(`sha256=${expected}`);
    }

    // Two attempts, each its own log row, linked by the stable GUID.
    const deliveries = (await sql.repo(REPO).webhookDeliveries.list()).filter(
      (entry) => entry.webhookId === "sign",
    );
    expect(deliveries).toHaveLength(2);
    expect(new Set(deliveries.map((entry) => entry.deliveryId))).toEqual(new Set([guid[0]!]));
    expect(deliveries.map((entry) => entry.attempt).sort()).toEqual([1, 2]);
    expect(deliveries.some((entry) => entry.ok)).toBe(true);
  });

  test("the SSRF guard still refuses a private target, permanently", async () => {
    const { sql, store, clock } = await harness();

    const webhooks = createWebhookDispatcher({
      store,
      publicUrl: "http://github.localhost",
      secretKey: SESSION_SECRET,
      allowPrivate: false,
      now: () => clock.now,
      queueIntervalSeconds: 0,
      maxAttempts: 5,
    });
    await sql.repo(REPO).webhooks.put(
      {
        id: "9",
        url: "http://127.0.0.1:1/hook",
        events: ["push"],
        active: true,
        secretCiphertext: "",
        createdAt: NOW,
        updatedAt: NOW,
        version: 1,
      },
      0,
    );

    await webhooks.queue!.enqueue(job({ webhookId: "9" }));
    expect(await webhooks.drain(1)).toEqual({
      delivered: 0,
      retried: 0,
      failed: 1,
      dropped: 0,
    });

    const deliveries = await sql.repo(REPO).webhookDeliveries.list();
    expect(deliveries).toHaveLength(1);
    expect(deliveries[0]?.error).toContain("private address");
    expect(deliveries[0]?.permanent).toBe(true);
    const [row] = await sql.leases.list({ kind: "webhook" });
    expect(row?.state).toBe("failed");
  });
});
