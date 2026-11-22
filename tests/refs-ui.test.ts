import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createApp } from "../src/app";
import type { ApiDeps } from "../src/api/v3/helpers";
import type { EnrouteClient } from "../src/enroute/api/client";
import type { EnrouteCommit } from "../src/enroute/api/objects";
import type { EnrouteRepository } from "../src/enroute/api/repository";
import { EnrouteError } from "../src/enroute/grpc/status";
import { createSessionService } from "../src/auth/session";
import { createJsonlStore } from "../src/store/store";
import type { RepositoryMeta } from "../src/store/types";

const NOW = 1_700_000_000;
const MAIN = "a".repeat(40);
const FEATURE = "b".repeat(40);
const MIDDLE = "c".repeat(40);

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const REPOSITORY: EnrouteRepository = {
  key: "acme/widgets",
  defaultBranch: "refs/heads/main",
  lastPush: NOW,
  objectFormat: "sha1",
};

function commit(id: string, summary: string, parents: string[]): EnrouteCommit {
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
function fakeEnroute(): { client: EnrouteClient; refs: Map<string, string> } {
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

function metadata(): RepositoryMeta {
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
function fixture() {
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
      devLogin: true,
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

describe("refs in the browser", () => {
  test("creates a branch from a source ref, through the API", async () => {
    const { app, refs, signIn, form } = fixture();
    const cookie = await signIn(["korrekt:acme:write"]);

    const created = await form(cookie, { name: "feature/widgets", source: "main" });
    expect(created.status).toBe(303);
    expect(created.headers.get("location")).toBe("/acme/widgets/branches");
    expect(refs.get("refs/heads/feature/widgets")).toBe(MAIN);

    const listed = await app.request("/acme/widgets/branches", { headers: { cookie } });
    expect(listed.status).toBe(200);
    const page = await listed.text();
    expect(page).toContain("feature/widgets");
    // The list says which ref is the default and which is protected, so a reader knows
    // what deleting would mean before they click.
    expect(page).toContain("Default");
    // A quiet row action that names its object, not a bordered "Delete" on every row.
    expect(page).toContain("Delete feature/widgets…");
    expect(page).toContain("btn btn--sm btn--quiet");
    expect(page).not.toMatch(/button[^>]*>\s*Delete\s*</);
  });

  test("refuses a name git itself would refuse, with the reason", async () => {
    const { app, refs, signIn, form } = fixture();
    const cookie = await signIn(["korrekt:acme:write"]);

    const response = await form(cookie, { name: "feature..oops", source: "main" });
    expect(response.status).toBe(422);
    const page = await response.text();
    expect(page).toContain("may not contain");
    // The reason names the rule; a stack trace or a bare 500 would not.
    expect(page).not.toContain("TypeError");
    expect([...refs.keys()].some((name) => name.includes(".."))).toBe(false);
  });

  test("deletes a branch only after its confirmation page", async () => {
    const { app, refs, signIn } = fixture();
    const cookie = await signIn(["korrekt:acme:write"]);

    const confirmation = await app.request("/acme/widgets/branches/feature/delete", {
      headers: { cookie },
    });
    expect(confirmation.status).toBe(200);
    const warning = await confirmation.text();
    expect(warning).toContain("Delete branch");
    expect(warning).toContain("feature");
    // A GET is a question, not a mutation: the branch is still there afterwards.
    expect(refs.has("refs/heads/feature")).toBe(true);

    const deleted = await app.request("/acme/widgets/branches/feature/delete", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: "confirm=1",
    });
    expect(deleted.status).toBe(303);
    expect(deleted.headers.get("location")).toBe("/acme/widgets/branches");
    expect(refs.has("refs/heads/feature")).toBe(false);
  });

  test("a delete without the confirmation is refused, and the branch survives", async () => {
    const { app, refs, signIn } = fixture();
    const cookie = await signIn(["korrekt:acme:write"]);

    const response = await app.request("/acme/widgets/branches/feature/delete", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: "",
    });
    expect(response.status).toBe(422);
    expect(refs.has("refs/heads/feature")).toBe(true);
  });

  test("a write the caller may not make is a 403, never a 404", async () => {
    const { app, signIn, form } = fixture();
    // Signed in, but with no `korrekt:acme:write` claim: the API refuses the write.
    const cookie = await signIn([]);

    const response = await form(cookie, { name: "sneaky", source: "main" });
    expect(response.status).toBe(403);
    const page = await response.text();
    expect(page).toContain("does not have permission");
    expect(page).not.toContain("Repository not found");
  });

  test("the compare page shows the commits and files between two refs", async () => {
    const { app, signIn } = fixture();
    const cookie = await signIn(["korrekt:acme:write"]);

    const response = await app.request("/acme/widgets/compare/main...feature", {
      headers: { cookie },
    });
    expect(response.status).toBe(200);
    const page = await response.text();
    expect(page).toContain("Draw the widget");
    expect(page).toContain("Add the widget table");
    // The base commit is where the branch left off, so it is not part of the comparison.
    expect(page).not.toContain("Initial commit");
    expect(page).toContain("src/widget.ts");
    expect(page).toContain("Compare &amp; pull request");
    expect(page).toContain('name="base" value="main"');
    expect(page).toContain('name="head" value="feature"');
  });

  test("a delete protection blocks is refused with the reason, not silently performed", async () => {
    const { app, refs, signIn, store } = fixture();
    const cookie = await signIn(["korrekt:acme:write"]);

    store.repo("acme/widgets").protections.put(
      {
        id: "refs/heads/feature",
        pattern: "refs/heads/feature",
        allowDirectPush: false,
        blockForce: true,
        blockDelete: true,
        requiredApprovals: 1,
        dismissStale: true,
        requireUpToDate: true,
        version: 1,
      },
      0,
    );

    // The list says the branch is protected before anyone reaches the delete page.
    const listed = await app.request("/acme/widgets/branches", { headers: { cookie } });
    expect(await listed.text()).toContain("Protected");

    const deleted = await app.request("/acme/widgets/branches/feature/delete", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: "confirm=1",
    });
    expect(deleted.status).toBe(422);
    expect(await deleted.text()).toContain("deletions are blocked");
    expect(refs.has("refs/heads/feature")).toBe(true);
  });

  test("creating a tag writes refs/tags, and deleting it asks first", async () => {
    const { app, refs, signIn } = fixture();
    const cookie = await signIn(["korrekt:acme:write"]);

    const created = await app.request("/acme/widgets/tags/new", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: "name=v1.0.0&source=main",
    });
    expect(created.status).toBe(303);
    expect(refs.get("refs/tags/v1.0.0")).toBe(MAIN);

    const deleted = await app.request("/acme/widgets/tags/v1.0.0/delete", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: "confirm=1",
    });
    expect(deleted.status).toBe(303);
    expect(refs.has("refs/tags/v1.0.0")).toBe(false);
  });
});
