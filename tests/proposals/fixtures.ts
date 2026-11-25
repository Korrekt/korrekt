import { afterEach } from "bun:test";

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { EnrouteClient } from "../../src/enroute/api/client";
import { decideAuthorize, type AuthorizeDeps } from "../../src/enroute/hooks/authorize";
import type { AuthorizeCall } from "../../src/enroute/hooks/codec";
import { type DispatchDeps } from "../../src/enroute/hooks/dispatch";
import { mintToken } from "../../src/enroute/hooks/token";
import { Reader } from "../../src/enroute/hooks/wire";
import { accessFromClaims } from "../../src/policy/access";
import { createProposalPolicy } from "../../src/policy/proposals";
import { createJsonlStore } from "../../src/store/store";
import type { RepositoryMeta } from "../../src/store/types";

export const SECRET = "test-secret";
export const NOW = 1_700_000_000;
export const MAIN = "c".repeat(40);
export const FIRST = "a".repeat(40);
export const SECOND = "b".repeat(40);
export const TEXT = new TextDecoder();

/** The routes answer JSON objects; the assertions care about a few fields of them. */
export async function bodyOf<T = Record<string, any>>(response: Response): Promise<T> {
  return (await response.json()) as T;
}

export const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

export type RefUpdate = { refname: string; oldObjectId?: string; newObjectId?: string };

/** Just enough of Enroute: the refs proposals move, and the commit a draft is titled after. */
export function fakeEnroute() {
  const refs = new Map<string, string>([["refs/heads/main", MAIN]]);
  const updates: RefUpdate[] = [];

  const client = {
    async getRepository(key: string) {
      if (key !== "acme/widgets") throw new Error(`no such repository: ${key}`);
      return {
        key,
        defaultBranch: "refs/heads/main",
        lastPush: NOW,
        objectFormat: "sha1" as const,
      };
    },
    async listRefs(_key: string, prefixes: string[] = []) {
      return {
        refs: [...refs.entries()]
          .filter(
            ([name]) => prefixes.length === 0 || prefixes.some((prefix) => name.startsWith(prefix)),
          )
          .map(([name, objectId]) => ({ name, objectId, updatedAt: NOW })),
        defaultBranch: "refs/heads/main",
      };
    },
    async updateRefs(_key: string, list: RefUpdate[]) {
      for (const update of list) {
        updates.push(update);
        if (update.newObjectId === undefined) refs.delete(update.refname);
        else refs.set(update.refname, update.newObjectId);
      }
      return list.map((update) => ({ refname: update.refname }));
    },
    async listCommits() {
      return {
        commits: [
          {
            id: FIRST,
            parentIds: [],
            treeId: "",
            author: { name: "Dana", email: "dana@example.com" },
            committer: { name: "Dana", email: "dana@example.com" },
            summary: "Fix the widget",
            body: "The widget was broken.",
          },
        ],
        nextPageToken: "",
      };
    },
  };

  return { client: client as unknown as EnrouteClient, refs, updates };
}

export const meta: RepositoryMeta = {
  id: "acme/widgets",
  key: "acme/widgets",
  description: "Widgets",
  private: false,
  archived: false,
  defaultBranch: "main",
  createdAt: NOW,
  updatedAt: NOW,
  createdBy: { sub: "user-octocat", login: "octocat" },
  version: 1,
};

export async function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "korrekt-proposals-"));
  dirs.push(dir);

  const store = createJsonlStore({ dataDir: dir, lock: false });
  await store.repositories.put(meta, 0);
  const enroute = fakeEnroute();

  const authorize: AuthorizeDeps = {
    tokenSecret: SECRET,
    repoExists: (key) => key === "acme/widgets",
    isPublic: () => true,
    accessFor: (claims) => accessFromClaims(store, claims),
    acceptsContributions: async (key) =>
      (await store.repositories.get(key))?.acceptOutsideContributions !== false,
  };

  const policy = {
    protections: () => [],
    defaultBranch: async () => "main",
    publicUrl: "http://github.localhost",
    proposals: createProposalPolicy({
      store,
      enroute: enroute.client,
      publicUrl: "http://github.localhost",
    }),
  };

  const hooks = (now = NOW): DispatchDeps => ({ authorize, now, policy });

  const token = (login: string, groups: string[]) =>
    mintToken({ sub: `user-${login}`, login, groups, exp: NOW + 3600 }, SECRET);

  async function authorizeWrite(login: string, groups: string[]): Promise<Grant> {
    const call: AuthorizeCall = {
      kind: "authorize",
      repoPath: "acme/widgets.git",
      access: "ACCESS_WRITE",
      headers: [
        {
          name: "authorization",
          value: `Basic ${new TextEncoder().encode(`anyone:${token(login, groups)}`).toBase64()}`,
        },
      ],
    };
    return grantOf(await decideAuthorize(call, authorize, NOW));
  }

  return { store, enroute, hooks, policy, authorize, token, authorizeWrite };
}

export interface Grant {
  kind: "granted" | "denied" | "empty";
  repoKey: string;
  actor: string;
  context: Uint8Array;
  denial: number;
}

export interface Fields {
  bytes: Map<number, Uint8Array[]>;
  varints: Map<number, number[]>;
}

/** A field-number view of one message, which is all these assertions need. */
export function fieldsOf(bytes: Uint8Array): Fields {
  const reader = new Reader(bytes);
  const fields: Fields = { bytes: new Map(), varints: new Map() };

  while (!reader.done) {
    const { field, wire } = reader.tag();
    if (wire === 2) {
      fields.bytes.set(field, [...(fields.bytes.get(field) ?? []), reader.bytes()]);
    } else if (wire === 0) {
      fields.varints.set(field, [...(fields.varints.get(field) ?? []), reader.varint()]);
    } else {
      throw new Error(`unexpected wire type ${wire}`);
    }
  }

  return fields;
}

export const first = (fields: Fields, number: number): Uint8Array | undefined =>
  fields.bytes.get(number)?.[0];

export const text = (fields: Fields, number: number): string =>
  TEXT.decode(first(fields, number) ?? new Uint8Array(0));

export function grantOf(bytes: Uint8Array): Grant {
  const answer = first(fieldsOf(bytes), 1);
  if (!answer) {
    return { kind: "empty", repoKey: "", actor: "", context: new Uint8Array(0), denial: 0 };
  }

  const response = fieldsOf(answer);
  const granted = first(response, 1);
  if (granted) {
    const fields = fieldsOf(granted);
    const repo = first(fields, 1);
    return {
      kind: "granted",
      repoKey: repo ? text(fieldsOf(repo), 1) : "",
      actor: text(fields, 2),
      context: first(fields, 3) ?? new Uint8Array(0),
      denial: 0,
    };
  }

  const denied = first(response, 2);
  return {
    kind: denied ? "denied" : "empty",
    repoKey: "",
    actor: "",
    context: new Uint8Array(0),
    denial: denied ? (fieldsOf(denied).varints.get(1)?.[0] ?? 0) : 0,
  };
}
