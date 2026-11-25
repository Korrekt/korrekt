import { afterEach, describe, expect, test } from "bun:test";
import { createWebhookDispatcher } from "../../src/webhooks/deliver";
import { NOW, SESSION_SECRET, REPO, servers, cleanup, harness, job } from "./fixtures";

afterEach(cleanup);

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
