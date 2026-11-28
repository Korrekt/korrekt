import { afterEach } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createApp } from "../../src/app";
import type { ApiDeps } from "../../src/api/v3/helpers";
import { createSessionService } from "../../src/auth/session";
import type { EnrouteClient } from "../../src/enroute/api/client";
import type { ApprovalRuleStore } from "../../src/policy/approval-rules";
import type { WebhookDispatcher } from "../../src/webhooks/deliver/types";
import { mintToken } from "../../src/enroute/hooks/token";
import type { ObjectStore } from "../../src/store/objects";
import { createJsonlStore } from "../../src/store/store";
import type { RepositoryMeta } from "../../src/store/types";
import { signIn as mintSession } from "../sign-in";

import { NOW, fakeEnroute } from "./fake-enroute";

export {
  COMMIT,
  FEATURE,
  INDEX,
  NOW,
  README,
  SUBTREE,
  TREE,
  fakeEnroute,
  json,
} from "./fake-enroute";

/** Fixture context per app, so a test that only destructures `app` can still sign in. */
const contexts = new WeakMap<object, Parameters<typeof mintSession>[0]>();

export async function sessionCookie(
  app: object,
  who?: Parameters<typeof mintSession>[1],
): Promise<string> {
  const context = contexts.get(app);
  if (!context) throw new Error("this app has no fixture context");
  return mintSession(context, who);
}

const dirs: string[] = [];

/** Every fixture writes to a temporary directory; this is what removes it after each test. */
export function installCleanup(): void {
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });
}

/** Enough of a PNG for the sniffer and the size check: signature, IHDR, dimensions. */
/**
 * A real 64×64 PNG. A hand-built header is not an image, and uploads are decoded before
 * they are stored (0061), so a header would now — correctly — be refused.
 */
export const PNG_64 = Uint8Array.fromBase64(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
);

/**
 * The smallest `ObjectStore` the routes use, with the bytes kept where a test can see them.
 *
 * The release-asset, issue-file and comment-file tests all need one: a bucket is a network
 * service, and what they check is the ledger and the round trip, not the wire.
 */
export class MemoryObjects implements ObjectStore {
  readonly items = new Map<string, Uint8Array>();

  async put(key: string, body: Uint8Array | Blob): Promise<void> {
    this.items.set(
      key,
      body instanceof Uint8Array ? body : new Uint8Array(await body.arrayBuffer()),
    );
  }

  async putFile(key: string, path: string): Promise<void> {
    this.items.set(key, new Uint8Array(await Bun.file(path).arrayBuffer()));
  }

  async get(key: string): Promise<{ body: ReadableStream<Uint8Array>; size?: number } | undefined> {
    const bytes = this.items.get(key);
    if (!bytes) return undefined;
    return { body: new Response(bytes).body as ReadableStream<Uint8Array>, size: bytes.length };
  }

  async head(key: string): Promise<{ size: number } | undefined> {
    const bytes = this.items.get(key);
    return bytes ? { size: bytes.length } : undefined;
  }

  async delete(key: string): Promise<void> {
    this.items.delete(key);
  }

  async deletePrefix(prefix: string): Promise<void> {
    for (const key of [...this.items.keys()]) {
      if (key.startsWith(prefix)) this.items.delete(key);
    }
  }
}

export async function fixture(
  options: Parameters<typeof fakeEnroute>[0] & {
    objects?: ObjectStore;
    webhooks?: WebhookDispatcher;
    approvalRules?: ApprovalRuleStore;
  } = {},
) {
  const dir = mkdtempSync(join(tmpdir(), "korrekt-api-"));
  dirs.push(dir);

  const store = createJsonlStore({ dataDir: dir, lock: false, objects: options.objects });
  const meta: RepositoryMeta = {
    id: "acme/widgets",
    key: "acme/widgets",
    description: "Widgets",
    private: false,
    archived: false,
    defaultBranch: "main",
    createdAt: NOW,
    updatedAt: NOW,
    createdBy: { sub: "user-1", login: "octocat" },
    version: 1,
  };
  await store.repositories.put(meta, 0);

  const enroute = fakeEnroute(options);
  const deps: ApiDeps = {
    enroute,
    store,
    registry: {
      ready: () => true,
      has: (key) => key === "acme/widgets",
      keys: () => ["acme/widgets"],
      refresh: async () => {},
      start: () => {},
      stop: () => {},
      noteCreated: () => {},
      noteDeleted: () => {},
      lastError: () => undefined,
    },
    publicUrl: "http://github.localhost",
    apiBaseUrl: "http://api.github.localhost",
    ghesVersion: "3.13.0",
    tokenSecret: "test-secret",
    now: () => NOW,
    ...(options.webhooks ? { webhooks: options.webhooks } : {}),
    ...(options.approvalRules ? { approvalRules: options.approvalRules } : {}),
  };

  const session = createSessionService({
    secret: "session-secret",
    publicUrl: "http://github.localhost",
    // Same wiring as production: a session and a token share one revocation list.
    isRevoked: (jti) => store.revocations.has(jti),
  });
  deps.session = session;

  const app = createApp({
    hooksUrl: "http://app:3000/api/enroute/hooks",
    getHookPublicKey: () => undefined,
    now: () => NOW,
    authorize: { tokenSecret: "test-secret" },
    api: { deps, apiHost: "api.github.localhost", publicUrl: "http://github.localhost" },
    web: {
      deps,
      session,
      sessionSecret: "session-secret",
      tokenSecret: "test-secret",
      publicUrl: "http://github.localhost",
      now: () => NOW,
    },
  });

  const token = mintToken(
    {
      sub: "user-1",
      login: "octocat",
      name: "Octo Cat",
      email: "octocat@example.com",
      groups: ["korrekt:acme:write"],
      exp: NOW + 3600,
      iat: NOW,
      jti: "j-1",
    },
    "test-secret",
  );

  const request = (path: string, init: RequestInit = {}) =>
    app.request(path, {
      ...init,
      headers: {
        authorization: `Bearer ${token}`,
        ...(init.headers as Record<string, string> | undefined),
      },
    });

  contexts.set(app, { session, store, now: () => NOW });

  return { app, request, store, deps, token, session };
}
