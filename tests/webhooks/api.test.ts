import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import {
  NOW,
  target,
  lastHeaders,
  lastBody,
  startTarget,
  stopTarget,
  cleanup,
  fixture,
  request,
} from "./fixtures";

beforeAll(startTarget);
afterAll(stopTarget);
afterEach(cleanup);

describe("webhook API and delivery", () => {
  test("creates, signs, records and redelivers", async () => {
    const { api, store } = await fixture({ allowPrivate: true });
    const url = `http://127.0.0.1:${target.port}/hook`;

    const created = await api.request(
      request("/repos/acme/widgets/hooks", {
        method: "POST",
        body: JSON.stringify({
          name: "web",
          active: true,
          events: ["push", "issues"],
          config: { url, content_type: "json", secret: "s3cret" },
        }),
      }),
    );
    expect(created.status).toBe(201);
    const hook = (await created.json()) as { id: number; config: { url: string } };
    expect(hook.config.url).toBe(url);

    const delivered = await api.request(
      request(`/repos/acme/widgets/hooks/${hook.id}/pings`, { method: "POST" }),
    );
    expect(delivered.status).toBe(202);
    const delivery = (await delivered.json()) as { guid: string; status: string };
    expect(delivery.status).toBe("OK");

    expect(lastHeaders.get("x-github-event")).toBe("ping");
    expect(lastHeaders.get("x-github-delivery")).toBe(delivery.guid);
    expect(lastHeaders.get("x-github-hook-id")).toBe(String(hook.id));

    const expected = new Bun.CryptoHasher("sha256", "s3cret").update(lastBody).digest("hex");
    expect(lastHeaders.get("x-hub-signature-256")).toBe(`sha256=${expected}`);
    const payload = JSON.parse(lastBody) as {
      repository: { full_name: string };
      hook: { id: number };
    };
    expect(payload.repository.full_name).toBe("acme/widgets");
    expect(payload.hook.id).toBe(Number(hook.id));

    const deliveries = await api.request(
      request(`/repos/acme/widgets/hooks/${hook.id}/deliveries`),
    );
    expect(deliveries.status).toBe(200);
    const listed = (await deliveries.json()) as Array<{ guid: string; status: string }>;
    expect(listed.length).toBe(1);
    expect(listed[0]?.guid).toBe(delivery.guid);

    const redelivered = await api.request(
      request(`/repos/acme/widgets/hooks/${hook.id}/deliveries/${delivery.guid}/attempts`, {
        method: "POST",
      }),
    );
    expect(redelivered.status).toBe(202);
    expect(lastBody).toBe(JSON.stringify(payload));
    expect((await store.repo("acme/widgets").webhookDeliveries.list()).length).toBe(2);

    const deleted = await api.request(
      request(`/repos/acme/widgets/hooks/${hook.id}`, { method: "DELETE" }),
    );
    expect(deleted.status).toBe(204);
    expect((await store.repo("acme/widgets").webhooks.list()).length).toBe(0);
  });

  test("refuses a private target for new webhooks unless the operator allows it", async () => {
    const { api } = await fixture({ allowPrivate: false });
    const response = await api.request(
      request("/repos/acme/widgets/hooks", {
        method: "POST",
        body: JSON.stringify({
          events: ["push"],
          config: { url: `http://127.0.0.1:${target.port}/hook` },
        }),
      }),
    );
    expect(response.status).toBe(422);
    expect(await response.text()).toContain("private address");
  });

  test("a delivery to a private address is refused and logged", async () => {
    const { store, webhooks } = await fixture({ allowPrivate: false });
    const hook = {
      id: "123",
      url: `http://127.0.0.1:${target.port}/hook`,
      events: ["push"],
      active: true,
      secretCiphertext: "",
      createdAt: NOW,
      updatedAt: NOW,
      version: 1,
    };
    await store.repo("acme/widgets").webhooks.put(hook, 0);

    const delivery = await webhooks.deliver({
      repo: "acme/widgets",
      webhook: hook,
      event: "push",
      data: { ref: "refs/heads/main" },
    });
    expect(delivery.status).toBe(0);
    expect(delivery.ok).toBe(false);
    expect(delivery.error).toContain("private address");
    expect((await store.repo("acme/widgets").webhookDeliveries.list()).length).toBe(1);
  });
});
