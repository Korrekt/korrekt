import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createApp } from "../src/app";
import { runDueMirrors } from "../src/api/v3/mirror";
import type { ApiDeps } from "../src/api/v3/helpers";
import type {
  EnrouteClient,
  PushRefSpec,
  PushToRemoteInput,
  RefPushOutcome,
} from "../src/enroute/api/client";
import { mintToken } from "../src/enroute/hooks/token";
import { createJsonlStore } from "../src/store/store";
import type { MirrorRecord, RepositoryMeta } from "../src/store/types";
import { createWebhookDispatcher } from "../src/webhooks/deliver";

const NOW = 1_700_000_000;
const TOKEN_SECRET = "push-mirror-token-secret";
const SESSION_SECRET = "push-mirror-session-secret";
const REPO = "acme/widgets";
const UPSTREAM = "https://github.com/acme/widgets.git";
const PASSWORD = "ghp-do-not-return-me";

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

interface Harness {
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

async function harness(options: { withWebhooks?: boolean } = {}): Promise<Harness> {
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

async function json<T = any>(response: Response): Promise<T> {
  return (await response.json()) as T;
}

async function configurePush(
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

describe("push mirrors (0048)", () => {
  test("records an explicit ref list, force off, and never returns the credential", async () => {
    const harnessed = await harness();
    const response = await configurePush(harnessed);
    expect(response.status).toBe(200);

    const body = await json(response);
    expect(body.direction).toBe("push");
    expect(body.upstream).toBe(UPSTREAM);
    expect(body.refs).toEqual([
      { source: "refs/heads/main", destination: "refs/heads/main" },
    ]);
    expect(body.force).toBe(false);
    expect(body.has_credentials).toBe(true);
    // A push mirror is the source of truth for its own repository.
    expect(body.read_only).toBe(false);
    expect(JSON.stringify(body)).not.toContain(PASSWORD);

    const record = (await harnessed.mirror())!;
    expect(record.direction).toBe("push");
    expect(record.prefixes).toEqual([]);
    expect(record.refs).toEqual([{ source: "refs/heads/main" }]);
    expect(record.force).toBe(false);
    expect(record.credentials).toBeUndefined();
    // Ciphertext is not the plaintext, and the record never carries the plaintext at all.
    expect(record.credentialsCiphertext).toBeDefined();
    expect(JSON.stringify(record)).not.toContain(PASSWORD);

    const read = await harnessed.request(`/api/v3/repos/${REPO}/mirror`);
    const readBody = await read.text();
    expect(readBody).not.toContain(PASSWORD);
    expect(JSON.parse(readBody).has_credentials).toBe(true);
  });

  test("pushes the configured refs with the decrypted credential", async () => {
    const harnessed = await harness();
    expect((await configurePush(harnessed)).status).toBe(200);

    const response = await harnessed.request(`/api/v3/repos/${REPO}/mirror/push`, {
      method: "POST",
    });
    expect(response.status).toBe(200);

    expect(harnessed.calls).toHaveLength(1);
    const call = harnessed.calls[0]!;
    expect(call.upstream).toBe(UPSTREAM);
    expect(call.refs).toEqual([{ source: "refs/heads/main", force: false }]);
    expect(call.credentials).toEqual({ token: PASSWORD });
    expect(call.atomic).toBe(false);

    const body = await json(response);
    expect(body.outcome.status).toBe("ok");
  });

  test("refuses a non-fast-forward without force instead of overwriting the remote", async () => {
    const harnessed = await harness();
    expect((await configurePush(harnessed)).status).toBe(200);

    const refused = await harnessed.request(`/api/v3/repos/${REPO}/mirror/push`, {
      method: "POST",
    });
    expect(refused.status).toBe(200);

    const body = await json(refused);
    expect(body.outcome.rejected).toEqual([
      {
        ref: "refs/heads/main",
        message: "the remote holds commits this repository does not; not a fast-forward",
      },
    ]);
    expect(body.outcome.changed).toEqual([]);
    // Nothing on the remote moved.
    expect(harnessed.remote.head).toBe("remote-only-commit");
    expect(harnessed.calls[0]?.refs.every((ref: PushRefSpec) => ref.force === false)).toBe(true);

    const record = (await harnessed.mirror())!;
    expect(record.lastRun?.rejected).toHaveLength(1);
  });

  test("force is a separate, acknowledged setting and then the ref moves", async () => {
    const harnessed = await harness();
    expect((await configurePush(harnessed)).status).toBe(200);

    // Force alone is refused: it discards what only the remote holds.
    const unacknowledged = await configurePush(harnessed, { force: true });
    expect(unacknowledged.status).toBe(422);
    expect(await unacknowledged.text()).toContain("acknowledge_force");
    expect((await harnessed.mirror())?.force).toBe(false);

    const acknowledged = await configurePush(harnessed, {
      force: true,
      acknowledge_force: true,
    });
    expect(acknowledged.status).toBe(200);
    expect((await json(acknowledged)).force).toBe(true);

    const pushed = await harnessed.request(`/api/v3/repos/${REPO}/mirror/push`, {
      method: "POST",
    });
    expect(pushed.status).toBe(200);
    expect((await json(pushed)).outcome.changed).toEqual([
      { ref: "refs/heads/main", change: "updated" },
    ]);
    expect(harnessed.remote.head).toBe("local-commit");
    expect(harnessed.calls[0]?.refs[0]?.force).toBe(true);
  });

  test("destructive or ambiguous configurations are refused loudly", async () => {
    const harnessed = await harness();

    const empty = await configurePush(harnessed, { refs: [] });
    expect(empty.status).toBe(422);
    expect(await empty.text()).toContain("at least one ref");

    const missing = await configurePush(harnessed, { refs: undefined });
    expect(missing.status).toBe(422);
    expect(await missing.text()).toContain("explicit refs list");

    const wildcard = await configurePush(harnessed, { refs: ["refs/heads/*"] });
    expect(wildcard.status).toBe(422);
    expect(await wildcard.text()).toContain("not a valid ref name");

    // An empty source is the contract's delete form; a mirror pushes content.
    const deletion = await configurePush(harnessed, {
      refs: [{ source: "", destination: "refs/heads/main" }],
    });
    expect(deletion.status).toBe(422);
    expect(await deletion.text()).toContain("delete a ref on the remote");

    const prefixes = await configurePush(harnessed, { prefixes: ["refs/heads/"] });
    expect(prefixes.status).toBe(422);
    expect(await prefixes.text()).toContain("refs, not prefixes");

    const duplicate = await configurePush(harnessed, {
      refs: [
        { source: "refs/heads/main", destination: "refs/heads/prod" },
        { source: "refs/heads/develop", destination: "refs/heads/prod" },
      ],
    });
    expect(duplicate.status).toBe(422);
    expect(await duplicate.text()).toContain("may appear once");

    // Nothing was written by any refused attempt.
    expect(await harnessed.mirror()).toBeUndefined();
  });

  test("changing direction in place is refused rather than silently inverting the mirror", async () => {
    const harnessed = await harness();
    const pull = await harnessed.request(`/api/v3/repos/${REPO}/mirror`, {
      method: "PUT",
      body: JSON.stringify({ upstream: UPSTREAM, prefixes: ["refs/heads/"] }),
    });
    expect(pull.status).toBe(200);

    const push = await configurePush(harnessed);
    expect(push.status).toBe(422);
    expect(await push.text()).toContain("Remove it");
    expect((await harnessed.mirror())?.direction).toBeUndefined();
  });

  test("refuses to store a credential when encryption is not configured", async () => {
    const harnessed = await harness({ withWebhooks: false });
    const response = await configurePush(harnessed);
    expect(response.status).toBe(422);
    expect(await response.text()).toContain("Credential encryption is not configured");

    // Without credentials the configuration is still storable for a public upstream.
    const anonymous = await configurePush(harnessed, { credentials: null });
    expect(anonymous.status).toBe(200);
    expect((await json(anonymous)).has_credentials).toBe(false);
  });

  test("each direction has its own trigger and the other one is refused", async () => {
    const harnessed = await harness();
    expect((await configurePush(harnessed)).status).toBe(200);

    const fetch = await harnessed.request(`/api/v3/repos/${REPO}/mirror/fetch`, {
      method: "POST",
    });
    expect(fetch.status).toBe(409);
    expect(await fetch.text()).toContain("push mirror");

    const pull = await harnessed.request(`/api/v3/repos/${REPO}/mirror`, {
      method: "DELETE",
    });
    expect(pull.status).toBe(204);
    const configuredPull = await harnessed.request(`/api/v3/repos/${REPO}/mirror`, {
      method: "PUT",
      body: JSON.stringify({ upstream: UPSTREAM, prefixes: ["refs/heads/"] }),
    });
    expect(configuredPull.status).toBe(200);

    const push = await harnessed.request(`/api/v3/repos/${REPO}/mirror/push`, {
      method: "POST",
    });
    expect(push.status).toBe(409);
    expect(await push.text()).toContain("pull mirror");
  });

  test("the timer pushes a push mirror instead of fetching from it", async () => {
    const harnessed = await harness();
    await configurePush(harnessed);

    const outcomes = await runDueMirrors({
      enroute: harnessed.enroute,
      store: harnessed.store,
      now: () => NOW,
      openCredential: (ciphertext) => harnessed.webhooks!.openMirrorCredential(ciphertext),
    });

    expect(outcomes).toHaveLength(1);
    expect(outcomes[0]?.status).toBe("ok");
    expect(harnessed.calls).toHaveLength(1);
    // A push mirror never calls FetchFromRemote: that would make the upstream the source
    // of truth and undo the push on the next tick.
    expect(harnessed.fetchCalls).toHaveLength(0);
  });

  test("a push mirror leaves the repository writable, unlike a pull mirror", async () => {
    // The copy the authorize hook returns names the upstream of a pull mirror; a push
    // mirror must never be read-only. `mirrorJson` is the state the UI and API read, so
    // this is where the distinction is asserted without a live hook.
    const harnessed = await harness();
    await configurePush(harnessed);
    const state = await json(await harnessed.request(`/api/v3/repos/${REPO}/mirror`));
    expect(state.read_only).toBe(false);
    expect(state.direction).toBe("push");
  });
});
