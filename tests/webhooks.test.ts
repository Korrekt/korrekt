import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createApiV3 } from "../src/api/v3";
import { announceCommit } from "../src/api/v3/commit-events";
import type { ApiDeps } from "../src/api/v3/helpers";
import type { EnrouteClient } from "../src/enroute/api/client";
import { mintToken } from "../src/enroute/hooks/token";
import { createJsonlStore } from "../src/store/store";
import { createWebhookDispatcher } from "../src/webhooks/deliver";
import { createWebhookSecretBox } from "../src/webhooks/secrets";

const NOW = 1_700_000_000;
const TOKEN_SECRET = "webhook-token-secret";
const SESSION_SECRET = "webhook-session-secret";
const dirs: string[] = [];
let target: ReturnType<typeof Bun.serve>;
let lastHeaders: Headers;
let lastBody = "";

beforeAll(() => {
  target = Bun.serve({
    port: 0,
    fetch: async (request) => {
      lastHeaders = request.headers;
      lastBody = await request.text();
      return new Response("accepted", { status: 202 });
    },
  });
});

afterAll(() => {
  target.stop(true);
});

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function token(): string {
  return mintToken(
    {
      sub: "user-1",
      login: "octocat",
      groups: ["korrekt:acme:write"],
      exp: NOW + 3600,
      iat: NOW,
      jti: crypto.randomUUID(),
    },
    TOKEN_SECRET,
  );
}

async function fixture(options: { allowPrivate: boolean }) {
  const dir = mkdtempSync(join(tmpdir(), "korrekt-webhooks-"));
  dirs.push(dir);
  const store = createJsonlStore({ dataDir: dir });
  await store.repositories.put(
    {
      id: "acme/widgets",
      key: "acme/widgets",
      description: "",
      private: true,
      archived: false,
      defaultBranch: "main",
      createdAt: NOW,
      updatedAt: NOW,
      createdBy: { sub: "user-1", login: "octocat" },
      version: 1,
    },
    0,
  );

  const enroute = {
    async getRepository(key: string) {
      return {
        key,
        defaultBranch: "refs/heads/main",
        lastPush: NOW,
        objectFormat: "sha1" as const,
      };
    },
    async listTree() {
      // No pipeline: a commit announced here must not need CI to answer.
      return { entries: [], truncated: false };
    },
  } as unknown as EnrouteClient;

  const webhooks = createWebhookDispatcher({
    store,
    publicUrl: "http://github.localhost",
    secretKey: SESSION_SECRET,
    allowPrivate: options.allowPrivate,
    // Seconds, like the store: a millisecond clock here put the delivery log in 58857.
    now: () => NOW,
  });

  const deps: ApiDeps = {
    enroute,
    store,
    registry: {
      has: () => true,
      ready: () => true,
      noteDeleted: () => {},
      noteCreated: () => {},
    } as never,
    publicUrl: "http://github.localhost",
    apiBaseUrl: "http://github.localhost/api/v3",
    ghesVersion: "3.13.0",
    tokenSecret: TOKEN_SECRET,
    now: () => NOW,
    webhooks,
  };
  return { api: createApiV3(deps), store, webhooks, deps };
}

function request(path: string, init: RequestInit = {}): Request {
  return new Request(`http://github.localhost${path}`, {
    ...init,
    headers: {
      authorization: `Bearer ${token()}`,
      ...(init.body ? { "content-type": "application/json" } : {}),
      ...(init.headers ?? {}),
    },
  });
}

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

describe("commits Korrekt makes", () => {
  test("reach a subscriber as a GitHub-shaped push", async () => {
    const { store, deps } = await fixture({ allowPrivate: true });
    const hook = {
      id: "987",
      url: `http://127.0.0.1:${target.port}/hook`,
      events: ["push"],
      active: true,
      secretCiphertext: "",
      createdAt: NOW,
      updatedAt: NOW,
      version: 1,
    };
    await store.repo("acme/widgets").webhooks.put(hook, 0);

    const before = "a".repeat(40);
    const after = "b".repeat(40);
    announceCommit(deps, {
      repoKey: "acme/widgets",
      branch: "main",
      before,
      after,
      actor: {
        sub: "user-1",
        login: "octocat",
        name: "Octo Cat",
        email: "octocat@example.com",
      },
      message: "docs: say more",
      timestamp: NOW,
    });

    for (
      let attempt = 0;
      attempt < 50 && (await store.repo("acme/widgets").webhookDeliveries.list()).length === 0;
      attempt++
    ) {
      await Bun.sleep(10);
    }

    expect(lastHeaders.get("x-github-event")).toBe("push");
    const payload = JSON.parse(lastBody) as {
      ref: string;
      before: string;
      after: string;
      created: boolean;
      deleted: boolean;
      forced: boolean;
      compare: string;
      commits: Array<{ id: string }>;
      head_commit: { id: string; message: string } | null;
      pusher: { name: string; email: string };
      repository: { full_name: string };
    };
    expect(payload.ref).toBe("refs/heads/main");
    expect(payload.before).toBe(before);
    expect(payload.after).toBe(after);
    expect(payload.created).toBe(false);
    expect(payload.deleted).toBe(false);
    expect(payload.forced).toBe(false);
    expect(payload.compare).toBe(
      `http://github.localhost/acme/widgets/compare/${before}...${after}`,
    );
    expect(payload.commits.map((commit) => commit.id)).toEqual([after]);
    expect(payload.head_commit).toMatchObject({ id: after, message: "docs: say more" });
    expect(payload.pusher).toEqual({ name: "Octo Cat", email: "octocat@example.com" });
    // The dispatcher adds the repository, which is part of the push event's shape.
    expect(payload.repository.full_name).toBe("acme/widgets");
  });
});

describe("webhook secret storage", () => {
  test("round-trips a secret and refuses a changed ciphertext", async () => {
    const box = createWebhookSecretBox(SESSION_SECRET);
    const sealed = await box.seal("s3cret");
    expect(await box.open(sealed)).toBe("s3cret");
    expect(await box.open(`${sealed}x`)).toBeUndefined();
    expect(await box.open("")).toBeUndefined();
  });
});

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

describe("delivery timestamps", () => {
  test("are recorded in seconds, which is what every projection assumes", async () => {
    const { store, webhooks } = await fixture({ allowPrivate: true });
    const hook = {
      id: "321",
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
    });
    // A millisecond clock here renders as the year 58857 in every delivery list.
    expect(delivery.createdAt).toBe(NOW);
  });
});
