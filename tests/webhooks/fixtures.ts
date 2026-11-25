import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApiV3 } from "../../src/api/v3";
import { announceCommit } from "../../src/api/v3/commit-events";
import type { ApiDeps } from "../../src/api/v3/helpers";
import type { EnrouteClient } from "../../src/enroute/api/client";
import { mintToken } from "../../src/enroute/hooks/token";
import { createJsonlStore } from "../../src/store/store";
import { createWebhookDispatcher } from "../../src/webhooks/deliver";
import { createWebhookSecretBox } from "../../src/webhooks/secrets";

export const NOW = 1_700_000_000;
export const TOKEN_SECRET = "webhook-token-secret";
export const SESSION_SECRET = "webhook-session-secret";
export const dirs: string[] = [];
export let target: ReturnType<typeof Bun.serve>;
export let lastHeaders: Headers;
export let lastBody = "";

export function startTarget(): void {
  target = Bun.serve({
    port: 0,
    fetch: async (request) => {
      lastHeaders = request.headers;
      lastBody = await request.text();
      return new Response("accepted", { status: 202 });
    },
  });
}

export function stopTarget(): void {
  target.stop(true);
}

export function cleanup(): void {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
}

export function token(): string {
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

export async function fixture(options: { allowPrivate: boolean }) {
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

export function request(path: string, init: RequestInit = {}): Request {
  return new Request(`http://github.localhost${path}`, {
    ...init,
    headers: {
      authorization: `Bearer ${token()}`,
      ...(init.body ? { "content-type": "application/json" } : {}),
      ...(init.headers ?? {}),
    },
  });
}
