import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createApiV3 } from "../src/api/v3";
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

function fixture(options: { allowPrivate: boolean }) {
  const dir = mkdtempSync(join(tmpdir(), "korrekt-webhooks-"));
  dirs.push(dir);
  const store = createJsonlStore({ dataDir: dir });
  store.repositories.put(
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
  } as unknown as EnrouteClient;

  const webhooks = createWebhookDispatcher({
    store,
    publicUrl: "http://github.localhost",
    secretKey: SESSION_SECRET,
    allowPrivate: options.allowPrivate,
    now: () => NOW * 1000,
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
  return { api: createApiV3(deps), store, webhooks };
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
    const { api, store } = fixture({ allowPrivate: true });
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

    const expected = new Bun.CryptoHasher("sha256", "s3cret")
      .update(lastBody)
      .digest("hex");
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
      request(
        `/repos/acme/widgets/hooks/${hook.id}/deliveries/${delivery.guid}/attempts`,
        { method: "POST" },
      ),
    );
    expect(redelivered.status).toBe(202);
    expect(lastBody).toBe(JSON.stringify(payload));
    expect(store.repo("acme/widgets").webhookDeliveries.list().length).toBe(2);

    const deleted = await api.request(
      request(`/repos/acme/widgets/hooks/${hook.id}`, { method: "DELETE" }),
    );
    expect(deleted.status).toBe(204);
    expect(store.repo("acme/widgets").webhooks.list().length).toBe(0);
  });

  test("refuses a private target for new webhooks unless the operator allows it", async () => {
    const { api } = fixture({ allowPrivate: false });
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
    const { store, webhooks } = fixture({ allowPrivate: false });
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
    store.repo("acme/widgets").webhooks.put(hook, 0);

    const delivery = await webhooks.deliver({
      repo: "acme/widgets",
      webhook: hook,
      event: "push",
      data: { ref: "refs/heads/main" },
    });
    expect(delivery.status).toBe(0);
    expect(delivery.ok).toBe(false);
    expect(delivery.error).toContain("private address");
    expect(store.repo("acme/widgets").webhookDeliveries.list().length).toBe(1);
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
