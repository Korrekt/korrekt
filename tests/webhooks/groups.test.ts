import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import {
  NOW,
  target,
  lastHeaders,
  lastBody,
  startTarget,
  stopTarget,
  cleanup,
  token,
  fixture,
  request,
} from "./fixtures";

beforeAll(startTarget);
afterAll(stopTarget);
afterEach(cleanup);

describe("group webhooks", () => {
  test("a group hook sees every repository the group owns, and nothing else", async () => {
    const { api, store, webhooks } = await fixture({ allowPrivate: true });
    const url = `http://127.0.0.1:${target.port}/hook`;

    const created = await api.request(
      request("/orgs/acme/hooks", {
        method: "POST",
        body: JSON.stringify({ events: ["push"], config: { url, secret: "s3cret" } }),
      }),
    );
    expect(created.status).toBe(201);
    const hook = (await created.json()) as { id: number; type: string };
    expect(hook.type).toBe("Organization");

    // A repository push reaches the group hook with the organization in the payload.
    webhooks.emit({
      repo: "acme/widgets",
      event: "push",
      actor: { sub: "user-1", login: "octocat" },
      data: { ref: "refs/heads/main" },
    });

    for (
      let attempt = 0;
      attempt < 50 && (await store.groupWebhookDeliveries.list()).length === 0;
      attempt++
    ) {
      await Bun.sleep(10);
    }

    const deliveries = await store.groupWebhookDeliveries.list();
    expect(deliveries).toHaveLength(1);
    expect(deliveries[0]!.group).toBe("acme");
    expect(deliveries[0]!.webhookId).toBe(String(hook.id));

    const payload = JSON.parse(lastBody) as {
      organization?: { login: string };
      repository?: { full_name: string };
    };
    expect(payload.organization?.login).toBe("acme");
    expect(payload.repository?.full_name).toBe("acme/widgets");
    expect(lastHeaders.get("x-github-hook-installation-target-type")).toBe("organization");

    // The signature is the same scheme as a repository hook, over the same bytes.
    const expected = new Bun.CryptoHasher("sha256", "s3cret").update(lastBody).digest("hex");
    expect(lastHeaders.get("x-hub-signature-256")).toBe(`sha256=${expected}`);

    // A repository in another group does not reach it.
    await store.repositories.put(
      {
        id: "other/widget",
        key: "other/widget",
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
    webhooks.emit({ repo: "other/widget", event: "push", data: { ref: "refs/heads/main" } });
    await Bun.sleep(50);
    expect(await store.groupWebhookDeliveries.list()).toHaveLength(1);

    const listed = (await (
      await api.request(request(`/orgs/acme/hooks/${hook.id}/deliveries`))
    ).json()) as Array<{
      status: string;
    }>;
    expect(listed).toHaveLength(1);
    expect(listed[0]!.status).toBe("OK");

    const deleted = await api.request(request(`/orgs/acme/hooks/${hook.id}`, { method: "DELETE" }));
    expect(deleted.status).toBe(204);
    expect(await store.groupWebhooks.list()).toHaveLength(0);
    // Deleting a hook deletes its delivery log with it.
    expect(await store.groupWebhookDeliveries.list()).toHaveLength(0);
  });

  test("only a group admin may install one", async () => {
    const { api } = await fixture({ allowPrivate: true });
    const outsider = new Request("http://github.localhost/orgs/other/hooks", {
      method: "POST",
      headers: { authorization: `Bearer ${token()}`, "content-type": "application/json" },
      body: JSON.stringify({ config: { url: "http://example.test/hook" } }),
    });
    expect((await api.request(outsider)).status).toBe(403);
  });

  test("a ping needs a repository to describe", async () => {
    const { api, store } = await fixture({ allowPrivate: true });
    await store.repositories.delete(
      "acme/widgets",
      (await store.repositories.get("acme/widgets"))!.version,
    );

    const created = await api.request(
      request("/orgs/acme/hooks", {
        method: "POST",
        body: JSON.stringify({ config: { url: `http://127.0.0.1:${target.port}/hook` } }),
      }),
    );
    const hook = (await created.json()) as { id: number };
    const ping = await api.request(
      request(`/orgs/acme/hooks/${hook.id}/pings`, { method: "POST" }),
    );
    expect(ping.status).toBe(422);
    expect(await ping.text()).toContain("no repository");
  });
});
