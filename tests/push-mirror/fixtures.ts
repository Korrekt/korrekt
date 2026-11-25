import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../../src/app";
import { runDueMirrors } from "../../src/api/v3/mirror";
import type { ApiDeps } from "../../src/api/v3/helpers";
import type {
  EnrouteClient,
  PushRefSpec,
  PushToRemoteInput,
  RefPushOutcome,
} from "../../src/enroute/api/client";
import { mintToken } from "../../src/enroute/hooks/token";
import { createJsonlStore } from "../../src/store/store";
import type { MirrorRecord, RepositoryMeta } from "../../src/store/types";
import { createWebhookDispatcher } from "../../src/webhooks/deliver";

export const NOW = 1_700_000_000;
export const TOKEN_SECRET = "push-mirror-token-secret";
export const SESSION_SECRET = "push-mirror-session-secret";
export const REPO = "acme/widgets";
export const UPSTREAM = "https://github.com/acme/widgets.git";
export const PASSWORD = "ghp-do-not-return-me";

export const dirs: string[] = [];

export function cleanup(): void {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
}

export interface Harness {
  request: (path: string, init?: RequestInit) => Promise<Response>;
  store: ReturnType<typeof createJsonlStore>;
  calls: PushToRemoteInput[];
  fetchCalls: unknown[];
  enroute: EnrouteClient;
  webhooks?: ReturnType<typeof createWebhookDispatcher>;
  /** The ref the "remote" holds; a force-less rewind must leave it alone. */
  remote: { head: string };
  setPush: (fn: (input: PushToRemoteInput) => Promise<RefPushOutcome[]>) => void;
  mirror: () => Promise<MirrorRecord | undefined>;
}

export async function harness(options: { withWebhooks?: boolean } = {}): Promise<Harness> {
  const dir = mkdtempSync(join(tmpdir(), "korrekt-push-mirror-"));
  dirs.push(dir);

  const store = createJsonlStore({ dataDir: dir, lock: false });
  const meta: RepositoryMeta = {
    id: REPO,
    key: REPO,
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

  const calls: PushToRemoteInput[] = [];
  const remote = { head: "remote-only-commit" };
  let pushImpl: (input: PushToRemoteInput) => Promise<RefPushOutcome[]> = async (input) => {
    const outcomes: RefPushOutcome[] = [];
    for (const ref of input.refs) {
      const destination = ref.destination ?? ref.source;
      // The remote already holds a commit this repository does not have. Enroute's own
      // check is what refuses it; a mirror that sent force would discard it here.
      if (ref.force !== true) {
        outcomes.push({
          destination,
          status: "STATUS_REJECTED",
          message: "the remote holds commits this repository does not; not a fast-forward",
        });
        continue;
      }
      remote.head = "local-commit";
      outcomes.push({ destination, status: "STATUS_UPDATED" });
    }
    return outcomes;
  };

  const fetchCalls: unknown[] = [];
  const enroute = {
    async getRepository(key: string) {
      return {
        key,
        defaultBranch: "refs/heads/main",
        lastPush: NOW,
        objectFormat: "sha1" as const,
      };
    },
    async pushToRemote(input: PushToRemoteInput) {
      calls.push(input);
      return pushImpl(input);
    },
    async fetchFromRemote(input: unknown) {
      fetchCalls.push(input);
      return [];
    },
  } as unknown as EnrouteClient;

  const webhooks =
    options.withWebhooks === false
      ? undefined
      : createWebhookDispatcher({
          store,
          publicUrl: "http://github.localhost",
          secretKey: SESSION_SECRET,
          allowPrivate: true,
          now: () => NOW,
          queueIntervalSeconds: 0,
        });

  const deps: ApiDeps = {
    enroute,
    store,
    registry: {
      ready: () => true,
      has: (key) => key === REPO,
      keys: () => [REPO],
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
    tokenSecret: TOKEN_SECRET,
    now: () => NOW,
    ...(webhooks ? { webhooks } : {}),
  };

  const app = createApp({
    hooksUrl: "http://app:3000/api/enroute/hooks",
    getHookPublicKey: () => undefined,
    now: () => NOW,
    authorize: { tokenSecret: TOKEN_SECRET },
    api: { deps, apiHost: "api.github.localhost", publicUrl: "http://github.localhost" },
  });

  const token = mintToken(
    {
      sub: "user-1",
      login: "octocat",
      groups: ["korrekt:acme:write"],
      exp: NOW + 3600,
      iat: NOW,
      jti: "j-1",
    },
    TOKEN_SECRET,
  );

  return {
    request: async (path, init = {}) =>
      app.request(path, {
        ...init,
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
          ...(init.headers as Record<string, string> | undefined),
        },
      }),
    store,
    calls,
    fetchCalls,
    enroute,
    webhooks,
    remote,
    setPush: (fn) => {
      pushImpl = fn;
    },
    mirror: async () => (await store.repositories.get(REPO))?.mirror,
  };
}

export async function json<T = any>(response: Response): Promise<T> {
  return (await response.json()) as T;
}

export async function configurePush(
  harnessed: Harness,
  body: Record<string, unknown> = {},
): Promise<Response> {
  return harnessed.request(`/api/v3/repos/${REPO}/mirror`, {
    method: "PUT",
    body: JSON.stringify({
      direction: "push",
      upstream: UPSTREAM,
      refs: ["refs/heads/main"],
      credentials: { token: PASSWORD },
      ...body,
    }),
  });
}
