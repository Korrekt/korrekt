import { afterEach } from "bun:test";

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApiV3 } from "../../src/api/v3";
import type { ApiDeps } from "../../src/api/v3/helpers";
import { parsePipeline } from "../../src/ci/config";
import { createRun } from "../../src/ci/queue";
import type { EnrouteClient } from "../../src/enroute/api/client";
import type { AuthorizeCall } from "../../src/enroute/hooks/codec";
import { mintToken } from "../../src/enroute/hooks/token";
import { Reader } from "../../src/enroute/hooks/wire";
import { createJsonlStore } from "../../src/store/store";

export const SECRET = "runner-credential-secret";
export const NOW = 1_700_000_000;
export const OWN_REPO = "acme/widgets";
export const OTHER_REPO = "acme/gadgets";
export const SHA = "a".repeat(40);

/** Denial codes, from the proto. */
export const FORBIDDEN = 2;

/**
 * A runner credential as D43 describes it: one repository, no groups, and nothing else.
 * The claim is written here by hand rather than through a minter, so the test states the
 * shape the server has to recognise instead of trusting the same helper that mints it.
 */
export function runnerToken(repo = OWN_REPO, overrides: Record<string, unknown> = {}): string {
  return mintToken(
    {
      sub: `runner:${repo}`,
      login: "runner-test",
      groups: [],
      runner: { repo },
      exp: NOW + 3600,
      iat: NOW,
      jti: crypto.randomUUID(),
      ...overrides,
    },
    SECRET,
  );
}

export function personToken(groups: string[] = [`korrekt:acme:write`]): string {
  return mintToken(
    {
      sub: "user-1",
      login: "octocat",
      groups,
      exp: NOW + 3600,
      iat: NOW,
      jti: crypto.randomUUID(),
    },
    SECRET,
  );
}

// ── the hook path ──────────────────────────────────────────────────────────

export const bearer = (token: string) => [{ name: "authorization", value: `Bearer ${token}` }];

export const call = (overrides: Partial<AuthorizeCall> = {}): AuthorizeCall => ({
  kind: "authorize",
  repoPath: `${OWN_REPO}.git`,
  access: "ACCESS_READ",
  headers: [],
  ...overrides,
});

export type Answer =
  | { kind: "granted"; repoKey: string; actor: string }
  | { kind: "denied"; denial: number }
  | { kind: "unknown" };

export const first = (fields: Map<number, Uint8Array[]>, field: number): Uint8Array | undefined =>
  fields.get(field)?.[0];

export function parseMessage(bytes: Uint8Array): Map<number, Uint8Array[]> {
  const reader = new Reader(bytes);
  const fields = new Map<number, Uint8Array[]>();
  while (!reader.done) {
    const { field, wire } = reader.tag();
    const value = wire === 2 ? reader.bytes() : reader.varint();
    const entry = typeof value === "number" ? new Uint8Array([value]) : value;
    fields.set(field, [...(fields.get(field) ?? []), entry]);
  }
  return fields;
}

/** The answer, read as the contract rather than byte for byte. */
export function answer(bytes: Uint8Array): Answer {
  const authorize = first(parseMessage(bytes), 1);
  if (!authorize) return { kind: "unknown" };
  const response = parseMessage(authorize);

  const granted = first(response, 1);
  if (granted) {
    const fields = parseMessage(granted);
    const repo = parseMessage(first(fields, 1) ?? new Uint8Array());
    return {
      kind: "granted",
      repoKey: new TextDecoder().decode(first(repo, 1)),
      actor: new TextDecoder().decode(first(fields, 2)),
    };
  }

  const denied = first(response, 2);
  if (denied) return { kind: "denied", denial: parseMessage(denied).get(1)?.[0]?.[0] ?? 0 };
  return { kind: "unknown" };
}

// ── the REST path ──────────────────────────────────────────────────────────

export const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

export async function app() {
  const dir = mkdtempSync(join(tmpdir(), "korrekt-runner-cred-"));
  dirs.push(dir);
  const store = createJsonlStore({ dataDir: dir, lock: false });

  for (const key of [OWN_REPO, OTHER_REPO]) {
    await store.repositories.put(
      {
        id: key,
        key,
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
  }

  const parsed = parsePipeline(
    ["jobs:", "  build:", "    image: alpine:3.20", "    steps:", "      - run: echo hello"].join(
      "\n",
    ),
  );
  if (!parsed.ok) throw new Error(parsed.errors.join("; "));
  for (const key of [OWN_REPO, OTHER_REPO]) {
    await createRun(store.repo(key), {
      repo: key,
      sha: SHA,
      ref: "refs/heads/main",
      event: "push",
      pipeline: parsed.pipeline,
      createdBy: "octocat",
      now: NOW,
    });
  }

  const enroute = {
    async getRepository(key: string) {
      return {
        key,
        defaultBranch: "refs/heads/main",
        lastPush: NOW,
        objectFormat: "sha1" as const,
      };
    },
    async listRefs() {
      return {
        defaultBranch: "refs/heads/main",
        refs: [{ name: "refs/heads/main", objectId: SHA }],
      };
    },
  } as unknown as EnrouteClient;

  const deps: ApiDeps = {
    enroute,
    store,
    registry: {
      keys: () => [OWN_REPO, OTHER_REPO],
      has: () => true,
      ready: () => true,
      noteDeleted: () => {},
      noteCreated: () => {},
    } as never,
    publicUrl: "http://github.localhost",
    apiBaseUrl: "http://github.localhost/api/v3",
    ghesVersion: "3.13.0",
    tokenSecret: SECRET,
    now: () => NOW,
  };

  return { api: createApiV3(deps), store };
}

export const post = (path: string, token: string, body?: unknown) =>
  new Request(`http://github.localhost${path}`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
