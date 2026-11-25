import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../../src/app";
import type { ApiDeps } from "../../src/api/v3/helpers";
import type { EnrouteClient } from "../../src/enroute/api/client";
import type { EnrouteCommit } from "../../src/enroute/api/objects";
import type { EnrouteRepository } from "../../src/enroute/api/repository";
import { EnrouteError } from "../../src/enroute/grpc/status";
import { createSessionService } from "../../src/auth/session";
import { createJsonlStore } from "../../src/store/store";
import type { RepositoryMeta } from "../../src/store/types";

export const NOW = 1_700_000_000;
export const MAIN = "a".repeat(40);
export const FEATURE = "b".repeat(40);
export const MIDDLE = "c".repeat(40);

export const dirs: string[] = [];

export function cleanup(): void {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
}

export const REPOSITORY: EnrouteRepository = {
  key: "acme/widgets",
  defaultBranch: "refs/heads/main",
  lastPush: NOW,
  objectFormat: "sha1",
};

export function commit(id: string, summary: string, parents: string[]): EnrouteCommit {
  const identity = { name: "Octo Cat", email: "octocat@example.com", timestamp: NOW };
  return {
    id,
    parentIds: parents,
    treeId: "d".repeat(40),
    author: identity,
    committer: identity,
    summary,
    body: "",
  };
}

/**
 * An Enroute that keeps refs in memory and honours the ref-update contract the deletion
 * path depends on: an update with no `newObjectId` is a delete, a missing ref is a
 * rejection rather than a throw.
 */
export function fakeEnroute(): { client: EnrouteClient; refs: Map<string, string> } {
  const refs = new Map<string, string>([
    ["refs/heads/main", MAIN],
    ["refs/heads/feature", FEATURE],
  ]);

  const commits = new Map<string, EnrouteCommit>([
    [MAIN, commit(MAIN, "Initial commit", [])],
    [MIDDLE, commit(MIDDLE, "Add the widget table", [MAIN])],
    [FEATURE, commit(FEATURE, "Draw the widget", [MIDDLE])],
  ]);

  const history = (sha: string): EnrouteCommit[] => {
    const chain: EnrouteCommit[] = [];
    let current = commits.get(sha);
    while (current) {
      chain.push(current);
      current = current.parentIds[0] ? commits.get(current.parentIds[0]) : undefined;
    }
    return chain;
  };

  const client: EnrouteClient = {
    async createRepository() {
      throw new EnrouteError(12, "not implemented in this test");
    },
    async getRepository(key) {
      if (key !== REPOSITORY.key) throw new EnrouteError(5, `no such repository: ${key}`);
      return REPOSITORY;
    },
    async listRepositories() {
      return { repositories: [REPOSITORY], nextPageToken: "" };
    },
    async listAllRepositories() {
      return [REPOSITORY];
    },
    async deleteRepository() {},
    async listRefs(_key, prefixes = []) {
      return {
        refs: [...refs.entries()]
          .filter(([name]) => prefixes.length === 0 || prefixes.some((p) => name.startsWith(p)))
          .map(([name, objectId]) => ({ name, objectId })),
        defaultBranch: "refs/heads/main",
      };
    },
    async updateRefs(_key, updates) {
      return updates.map((update) => {
        if (update.newObjectId === undefined) {
          // Enroute refuses a delete that does not say which commit it expects to find, so
          // the fake does too: a fake more permissive than the contract hides a real bug.
          if (!update.oldObjectId) {
            return {
              refname: update.refname,
              rejection: {
                reason: "REASON_POLICY" as const,
                message: `deleting ${update.refname} needs its old_object_id`,
              },
            };
          }
          if (!refs.has(update.refname)) {
            return {
              refname: update.refname,
              rejection: {
                reason: "REASON_MISSING_OBJECTS" as const,
                message: `${update.refname} does not exist`,
              },
            };
          }
          refs.delete(update.refname);
          return { refname: update.refname };
        }
        if (refs.has(update.refname)) {
          return {
            refname: update.refname,
            rejection: {
              reason: "REASON_ALREADY_EXISTS" as const,
              message: `${update.refname} already exists`,
            },
          };
        }
        refs.set(update.refname, update.newObjectId);
        return { refname: update.refname };
      });
    },
    async isAncestor(_key, ancestor, descendant) {
      if (ancestor === descendant) return true;
      return history(descendant).some((entry) => entry.id === ancestor);
    },
    async getObject() {
      throw new EnrouteError(5, "no such object");
    },
    async listTree() {
      return { entries: [], truncated: false };
    },
    async listCommits(_key, commitId, options = {}) {
      const chain = history(commitId);
      return { commits: chain.slice(0, options.limit ?? chain.length), nextPageToken: "" };
    },
    async diffCommit() {
      return {
        changes: [{ path: "src/widget.ts", status: "modified", newObjectId: "e".repeat(40) }],
        truncated: false,
      };
    },
    async findMergeBases() {
      return { baseCommitIds: [MAIN], exhausted: false };
    },
    async createCommit() {
      return { commitId: MAIN, treeId: "d".repeat(40) };
    },
    close() {},
  };

  return { client, refs };
}

export function metadata(): RepositoryMeta {
  return {
    id: "acme/widgets",
    key: "acme/widgets",
    description: "",
    homepage: "",
    topics: [],
    private: false,
    archived: false,
    defaultBranch: "main",
    createdAt: NOW,
    updatedAt: NOW,
    createdBy: { sub: "user-1", login: "octocat" },
    version: 1,
  };
}

/**
 * The whole app, with the web tier calling the API over its real routes. The web pages are
 * a client of `/api/v3` (D19), so a test that stubbed the API would prove nothing about
 * whether the browser can actually branch or delete.
 */
export function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "korrekt-refs-ui-"));
  dirs.push(dir);
  const store = createJsonlStore({ dataDir: dir, lock: false });
  store.repositories.put(metadata(), 0);

  const { client, refs } = fakeEnroute();
  const deps: ApiDeps = {
    enroute: client,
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
  };

  const session = createSessionService({
    secret: "session-secret",
    publicUrl: "http://github.localhost",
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

  async function signIn(groups: string[]): Promise<string> {
    const token = await session.issue({ sub: "user-1", login: "octocat", groups }, NOW);
    if (!token) throw new Error("the session service is not enabled");
    return `korrekt_session=${token}`;
  }

  const form = (cookie: string, body: Record<string, string>) =>
    app.request("/acme/widgets/branches/new", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(body).toString(),
    });

  return { app, refs, signIn, form, store };
}
