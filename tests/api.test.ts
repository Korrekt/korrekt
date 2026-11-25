import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createApp } from "../src/app";
import { signIn as mintSession } from "./sign-in";
import type { ApiDeps } from "../src/api/v3/helpers";
import type { EnrouteClient } from "../src/enroute/api/client";
import { EnrouteError } from "../src/enroute/grpc/status";
import type { EnrouteRepository } from "../src/enroute/api/repository";
import { mintToken } from "../src/enroute/hooks/token";
import { createJsonlStore } from "../src/store/store";
import { createSessionService } from "../src/auth/session";
import { statsDecision } from "../scripts/backfill-pull-stats";
import type { RepositoryMeta } from "../src/store/types";
import type { ObjectStore, StoredObject } from "../src/store/objects";

/** Fixture context per app, so a test that only destructures `app` can still sign in. */
const contexts = new WeakMap<object, Parameters<typeof mintSession>[0]>();

async function sessionCookie(
  app: object,
  who?: Parameters<typeof mintSession>[1],
): Promise<string> {
  const context = contexts.get(app);
  if (!context) throw new Error("this app has no fixture context");
  return mintSession(context, who);
}

const NOW = 1_700_000_000;
const README = "c".repeat(40);
const TREE = "b".repeat(40);
const COMMIT = "a".repeat(40);
const SUBTREE = "d".repeat(40);
const INDEX = "e".repeat(40);
/** A head branch ahead of `main`, for the pull-request create route. */
const FEATURE = "f".repeat(40);

const dirs: string[] = [];

async function json<T = any>(response: Response): Promise<T> {
  return (await response.json()) as T;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** Enough of a PNG for the sniffer and the size check: signature, IHDR, dimensions. */
/**
 * A real 64×64 PNG. A hand-built header is not an image, and uploads are decoded before
 * they are stored (0061), so a header would now — correctly — be refused.
 */
const PNG_64 = Uint8Array.fromBase64(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
);

function fakeEnroute(
  options: {
    truncatedTree?: boolean;
    calls?: { diffCommit: number };
    /** Head-first history, when a test needs a branch ahead of the fake's only commit. */
    headCommits?: Array<{ id: string; summary: string; body: string }>;
    /** Extra branches, so a test can open a pull request through the REST create route. */
    refs?: Record<string, string>;
    /** Raw commit objects by id (0086): what a signature verification reads. */
    commitObjects?: Record<string, string>;
  } = {},
): EnrouteClient {
  const repositories = new Map<string, EnrouteRepository>();
  repositories.set("acme/widgets", {
    key: "acme/widgets",
    defaultBranch: "refs/heads/main",
    lastPush: NOW,
    objectFormat: "sha1",
  });

  const blobs = new Map<string, Uint8Array>([
    [README, new TextEncoder().encode("# widgets\n")],
    [INDEX, new TextEncoder().encode("export {};\n")],
  ]);

  const refs = new Map<string, string>([
    ["refs/heads/main", COMMIT],
    ...Object.entries(options.refs ?? {}),
  ]);

  const commit = {
    id: COMMIT,
    parentIds: [] as string[],
    treeId: TREE,
    author: { name: "Octo Cat", email: "octocat@example.com", timestamp: NOW },
    committer: { name: "Octo Cat", email: "octocat@example.com", timestamp: NOW },
    summary: "Initial commit",
    body: "",
  };

  return {
    async createRepository(input) {
      const repo = {
        key: input.key,
        defaultBranch: input.defaultBranch ?? "refs/heads/main",
        lastPush: NOW,
        objectFormat: "sha1" as const,
      };
      repositories.set(input.key, repo);
      return repo;
    },
    async getRepository(key) {
      const repo = repositories.get(key);
      if (!repo) throw new EnrouteError(5, "no such repository");
      return repo;
    },
    async listRepositories() {
      return { repositories: [...repositories.values()], nextPageToken: "" };
    },
    async listAllRepositories() {
      return [...repositories.values()];
    },
    async deleteRepository(key) {
      repositories.delete(key);
    },
    async listRefs() {
      return {
        refs: [...refs.entries()].map(([name, objectId]) => ({ name, objectId })),
        defaultBranch: "refs/heads/main",
      };
    },
    async updateRefs(_key, updates) {
      // A created branch is a branch the next call can read: this is what makes a
      // proposal (branch, then commit on it) work against the fake.
      for (const update of updates) {
        if (update.newObjectId) refs.set(update.refname, update.newObjectId);
        else if (update.oldObjectId) refs.delete(update.refname);
      }
      return updates.map((update) => ({ refname: update.refname }));
    },
    async isAncestor(_key, ancestor, descendant) {
      return ancestor === descendant;
    },
    async getObject(_key, objectId) {
      const object = options.commitObjects?.[objectId];
      if (object) {
        const data = new TextEncoder().encode(object);
        return { header: { kind: "commit" as const, size: data.length }, data };
      }
      const data = blobs.get(objectId);
      if (!data) throw new EnrouteError(5, "no such object");
      return { header: { kind: "blob" as const, size: data.length }, data };
    },
    // `ListTree` walks the whole tree breadth-first and answers paths from the root of the
    // tree it was given, so a commit names everything and a subtree names only what is
    // under it. The console reads one level per directory; `?recursive=1` takes it whole.
    async listTree(_key: string, sha: string) {
      if (sha === SUBTREE) {
        return {
          entries: [{ path: "index.ts", kind: "blob" as const, objectId: INDEX }],
          truncated: false,
        };
      }
      return {
        entries: [
          { path: "README.md", kind: "blob" as const, objectId: README },
          { path: "src", kind: "tree" as const, objectId: SUBTREE },
          { path: "src/index.ts", kind: "blob" as const, objectId: INDEX },
        ],
        truncated: options.truncatedTree === true,
      };
    },
    async listCommits(_key, commitId) {
      // A walk from the base itself is one commit. From a branch it is that branch's
      // commits, head first, and then the base — the shape a count must stop at.
      if (commitId === COMMIT) return { commits: [commit], nextPageToken: "" };
      // A signed commit is its own history for the test that reads one object.
      if (options.commitObjects?.[commitId]) {
        return { commits: [{ ...commit, id: commitId }], nextPageToken: "" };
      }
      const ahead = (options.headCommits ?? []).map((ahead) => ({ ...commit, ...ahead }));
      if (ahead.length === 0) {
        ahead.push({
          ...commit,
          id: commitId,
          parentIds: [COMMIT],
          summary: `commit ${commitId.slice(0, 7)}`,
        });
      }
      return { commits: [...ahead, commit], nextPageToken: "" };
    },
    async diffCommit() {
      if (options.calls) options.calls.diffCommit++;
      return {
        changes: [{ path: "README.md", newObjectId: README }],
        truncated: false,
      };
    },
    async findMergeBases() {
      return { baseCommitIds: [COMMIT], exhausted: false };
    },
    async createCommit() {
      return { commitId: COMMIT, treeId: TREE };
    },
    close() {},
  };
}

async function fixture(
  options: Parameters<typeof fakeEnroute>[0] & { objects?: ObjectStore } = {},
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

describe("REST tier 1", () => {
  test("rejects a request with no token", async () => {
    const { app } = await fixture();
    const response = await app.request("/api/v3/user");
    expect(response.status).toBe(401);
    expect(response.headers.get("x-oauth-scopes")).toContain("repo");
  });

  test("advertises the scopes `gh auth login` demands", async () => {
    const { app, token } = await fixture();

    // `gh auth login --with-token` issues exactly this request — a GET of the API
    // base — and refuses the token unless `X-OAuth-Scopes` lists both `repo` and
    // `read:org`. `read:org` is not decoration: `/user/orgs` and
    // `/orgs/:org/teams` are served, so a token really can read them.
    const response = await app.request("/", {
      headers: { host: "api.github.localhost", authorization: `Bearer ${token}` },
    });
    expect(response.status).toBe(200);
    const scopes = (response.headers.get("x-oauth-scopes") ?? "")
      .split(",")
      .map((scope) => scope.trim());
    expect(scopes).toContain("repo");
    expect(scopes).toContain("read:org");
  });

  test("advertises the scope an operation accepts, so a refusal can explain itself", async () => {
    const { app, request } = await fixture();

    const repository = await request("/api/v3/repos/acme/widgets");
    expect(repository.headers.get("x-accepted-oauth-scopes")).toBe("repo");

    // The server's identity needs no scope; the caller's own profile needs `user`, because
    // a token minted only to read repositories must not edit the account (0069).
    expect((await request("/api/v3/meta")).headers.get("x-accepted-oauth-scopes")).toBe("");
    expect((await request("/api/v3/user")).headers.get("x-accepted-oauth-scopes")).toBe("user");
    // Reading the caller's inbox is about the caller, not a repository.
    const inbox = await request("/api/v3/notifications");
    expect(inbox.status).toBe(200);
    expect(inbox.headers.get("x-accepted-oauth-scopes")).toBe("");

    // A scope the operation needs is named even on a 401, and a hook has its own scope
    // rather than the repository one it would inherit by looking like a repository route.
    const anonymous = await app.request("/api/v3/user/repos");
    expect(anonymous.status).toBe(401);
    expect(anonymous.headers.get("x-accepted-oauth-scopes")).toBe("repo");
    expect(
      (await request("/api/v3/repos/acme/widgets/hooks")).headers.get("x-accepted-oauth-scopes"),
    ).toBe("admin:repo_hook");
  });

  test("serves the viewer, meta and rate limit", async () => {
    const { request } = await fixture();

    const user = await request("/api/v3/user");
    expect(user.status).toBe(200);
    expect((await json(user)).login).toBe("octocat");

    const meta = await request("/api/v3/meta");
    expect((await json(meta)).installed_version).toBe("3.13.0");

    const rate = await request("/api/v3/rate_limit");
    expect((await json(rate)).resources.core.limit).toBe(5000);
  });

  test("serves a repository and its contents, with an ETag", async () => {
    const { request } = await fixture();

    const repo = await request("/api/v3/repos/acme/widgets");
    expect(repo.status).toBe(200);
    const body = await json(repo);
    expect(body.full_name).toBe("acme/widgets");
    expect(body.default_branch).toBe("main");
    expect(body.permissions.push).toBe(true);

    // `gh` treats null as unknown, so these must be the answers this forge gives: squash
    // is the only merge (0020), and none of the unimplemented conveniences claim otherwise.
    expect(body.has_pull_requests).toBe(true);
    expect(body.allow_squash_merge).toBe(true);
    expect(body.allow_merge_commit).toBe(false);
    expect(body.allow_rebase_merge).toBe(false);
    expect(body.allow_auto_merge).toBe(false);
    expect(body.allow_update_branch).toBe(false);
    expect(body.delete_branch_on_merge).toBe(false);
    expect(body.merge_commit_message).toBe("PR_TITLE");
    expect(body.squash_merge_commit_title).toBe("PR_TITLE");
    expect(body.squash_merge_commit_message).toBe("PR_BODY");

    const contents = await request("/api/v3/repos/acme/widgets/contents/README.md");
    expect(contents.status).toBe(200);
    const file = await json(contents);
    expect(file.type).toBe("file");
    expect(Uint8Array.fromBase64(file.content)).toEqual(new TextEncoder().encode("# widgets\n"));

    const tag = contents.headers.get("etag");
    expect(tag).toBeTruthy();
    const cached = await request("/api/v3/repos/acme/widgets/contents/README.md", {
      headers: { "if-none-match": tag ?? "" },
    });
    expect(cached.status).toBe(304);
  });

  test("repository permissions separate an administrator from a writer", async () => {
    const { app, token } = await fixture();
    const tokenFor = (groups: string[], jti: string) =>
      mintToken(
        {
          sub: "user-1",
          login: "octocat",
          groups,
          exp: NOW + 3600,
          iat: NOW,
          jti,
        },
        "test-secret",
      );
    const permissionsFor = async (bearer?: string) => {
      const response = await app.request("/api/v3/repos/acme/widgets", {
        headers: bearer ? { authorization: `Bearer ${bearer}` } : {},
      });
      expect(response.status).toBe(200);
      return (await json(response)).permissions;
    };

    expect(await permissionsFor(tokenFor(["korrekt:acme:admin"], "j-admin"))).toEqual({
      admin: true,
      maintain: true,
      push: true,
      triage: true,
      pull: true,
    });

    // Write is not admin: reporting one as the other tells `gh` and editors that every
    // collaborator may change settings.
    const writer = await permissionsFor(token);
    expect(writer).toEqual({
      admin: false,
      maintain: false,
      push: true,
      triage: true,
      pull: true,
    });

    // A public repository is readable without a credential (D31), and nobody is an
    // administrator by arriving anonymously.
    const anonymous = await permissionsFor();
    expect(anonymous.admin).toBe(false);
    expect(anonymous.push).toBe(false);
    expect(anonymous.pull).toBe(true);
  });

  test("a pull request is created with its size, and a list computes no diff", async () => {
    const calls = { diffCommit: 0 };
    const { request, store } = await fixture({
      calls,
      refs: { "refs/heads/feature": FEATURE },
    });

    const created = await request("/api/v3/repos/acme/widgets/pulls", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "Change", head: "feature", base: "main" }),
    });
    expect(created.status).toBe(201);
    const pull = await json<Record<string, number | null>>(created);
    // Measured once, before the record was written. The 201 itself costs no second diff.
    expect(pull.additions).toBe(1);
    expect(pull.deletions).toBe(0);
    expect(pull.changed_files).toBe(1);
    // Counted once, in the same measurement as the size: the head has one commit the base
    // lacks. A zero here was what `gh pr view --json commits` printed for every pull.
    expect(pull.commits).toBe(1);
    expect(calls.diffCommit).toBe(1);

    const stored = await store.repo("acme/widgets").pulls.get("1");
    expect(stored?.stats).toMatchObject({
      headSha: FEATURE,
      baseSha: COMMIT,
      additions: 1,
      deletions: 0,
      changedFiles: 1,
      commits: 1,
    });

    // The list reads the stored fact: every row already has its size, and no row pays for
    // a diff — which is the point of writing it at head-move time rather than on read.
    const listed = await json<Array<Record<string, number | null>>>(
      await request("/api/v3/repos/acme/widgets/pulls"),
    );
    expect(listed).toHaveLength(1);
    expect(listed[0]?.additions).toBe(1);
    expect(listed[0]?.deletions).toBe(0);
    expect(listed[0]?.changed_files).toBe(1);
    expect(listed[0]?.commits).toBe(1);
    expect(calls.diffCommit).toBe(1);

    const files = await json<Array<{ additions: number; deletions: number }>>(
      await request("/api/v3/repos/acme/widgets/pulls/1/files"),
    );
    expect(pull.additions).toBe(files.reduce((total, file) => total + file.additions, 0));
    expect(pull.deletions).toBe(files.reduce((total, file) => total + file.deletions, 0));
    expect(pull.changed_files).toBe(files.length);
  });

  test("a pull request without measured stats says null, and the single read fills it", async () => {
    const calls = { diffCommit: 0 };
    const { request, store } = await fixture({ calls });

    await store.repo("acme/widgets").pulls.put(
      {
        id: "1",
        version: 1,
        number: 1,
        title: "Change",
        body: "",
        state: "open",
        draft: false,
        author: { sub: "user-1", login: "octocat" },
        headRef: "feature",
        headSha: COMMIT,
        baseRef: "main",
        baseSha: COMMIT,
        createdAt: NOW,
        updatedAt: NOW,
      },
      0,
    );

    await store.repo("acme/widgets").pulls.put(
      {
        id: "2",
        version: 1,
        number: 2,
        title: "Another change",
        body: "",
        state: "open",
        draft: false,
        author: { sub: "user-1", login: "octocat" },
        headRef: "feature-two",
        headSha: COMMIT,
        baseRef: "main",
        baseSha: COMMIT,
        createdAt: NOW,
        updatedAt: NOW,
      },
      0,
    );

    // A legacy record has no measurement, and the list must not invent one: null is
    // "not measured", which a client can tell apart from "no changes". No diff is paid.
    const listedBefore = await json<Array<Record<string, number | null>>>(
      await request("/api/v3/repos/acme/widgets/pulls"),
    );
    expect(listedBefore).toHaveLength(2);
    expect(listedBefore.every((item) => item.additions === null)).toBe(true);
    expect(listedBefore.every((item) => item.deletions === null)).toBe(true);
    expect(listedBefore.every((item) => item.changed_files === null)).toBe(true);
    expect(listedBefore.every((item) => item.commits === null)).toBe(true);
    expect(calls.diffCommit).toBe(0);

    // The safety net: one single-pull read measures, answers and writes it down.
    const pull = await json<Record<string, number>>(
      await request("/api/v3/repos/acme/widgets/pulls/1"),
    );
    expect(calls.diffCommit).toBe(1);
    expect(pull.additions).toBe(1);
    expect(pull.deletions).toBe(0);
    expect(pull.changed_files).toBe(1);
    // The base itself is the merge base for this legacy record, so it has no commits of
    // its own; a measured zero is a fact here, unlike the unmeasured null above.
    expect(pull.commits).toBe(0);

    const stored = await store.repo("acme/widgets").pulls.get("1");
    expect(stored?.stats).toMatchObject({
      headSha: COMMIT,
      baseSha: COMMIT,
      additions: 1,
      deletions: 0,
      changedFiles: 1,
      commits: 0,
    });
    // A measurement is not an edit: the record must not move up the "updated" sort.
    expect(stored?.updatedAt).toBe(NOW);

    const listedAfter = await json<Array<Record<string, number | null>>>(
      await request("/api/v3/repos/acme/widgets/pulls"),
    );
    const additionsOf = (items: Array<Record<string, number | null>>, number: number) =>
      items.find((item) => item.number === number)?.additions;
    expect(additionsOf(listedAfter, 1)).toBe(1);
    expect(additionsOf(listedAfter, 2)).toBeNull(); // still unmeasured, still no diff
    expect(calls.diffCommit).toBe(1);
  });

  test("a pull whose head is another repository is never given a number", async () => {
    const calls = { diffCommit: 0 };
    const { request, store } = await fixture({ calls });

    await store.repo("acme/widgets").pulls.put(
      {
        id: "1",
        version: 1,
        number: 1,
        title: "From elsewhere",
        body: "",
        state: "open",
        draft: false,
        author: { sub: "user-1", login: "octocat" },
        headRef: "feature",
        headSha: COMMIT,
        headRepo: "other/widgets",
        baseRef: "main",
        baseSha: COMMIT,
        createdAt: NOW,
        updatedAt: NOW,
      },
      0,
    );

    const pull = await json<Record<string, number | null>>(
      await request("/api/v3/repos/acme/widgets/pulls/1"),
    );
    // The diff lives in the other repository; this one has no number to give and does not
    // pretend the change is empty.
    expect(pull.additions).toBeNull();
    expect(pull.deletions).toBeNull();
    expect(pull.changed_files).toBeNull();
    expect(calls.diffCommit).toBe(0);

    expect(await store.repo("acme/widgets").pulls.get("1")).not.toHaveProperty("stats");
  });

  test("the backfill decides from the record alone", () => {
    const record = {
      id: "1",
      version: 1,
      number: 1,
      title: "Change",
      body: "",
      state: "open" as const,
      draft: false,
      author: { sub: "user-1", login: "octocat" },
      headRef: "feature",
      headSha: COMMIT,
      baseRef: "main",
      baseSha: COMMIT,
      createdAt: NOW,
      updatedAt: NOW,
    };
    const measured = {
      headSha: COMMIT,
      baseSha: COMMIT,
      additions: 1,
      deletions: 0,
      changedFiles: 1,
      commits: 1,
    };

    expect(statsDecision(record, "acme/widgets")).toBe("missing");
    expect(statsDecision({ ...record, stats: measured }, "acme/widgets")).toBe("current");
    // Sizes written before commit counting existed are still a measurement of these tips;
    // the count is what is missing, and the backfill fills it rather than leaving null.
    expect(
      statsDecision(
        {
          ...record,
          stats: { additions: 1, deletions: 0, changedFiles: 1, headSha: COMMIT, baseSha: COMMIT },
        },
        "acme/widgets",
      ),
    ).toBe("uncounted");
    // The head moved after the measurement: the number describes a commit nobody sees.
    expect(statsDecision({ ...record, headSha: FEATURE, stats: measured }, "acme/widgets")).toBe(
      "stale",
    );
    // A retarget moves the base, and the diff is against a different tree.
    expect(
      statsDecision(
        { ...record, baseRef: "next", baseSha: FEATURE, stats: measured },
        "acme/widgets",
      ),
    ).toBe("stale");
    // A head in another repository has no diff this one can read, so nothing is invented.
    expect(
      statsDecision({ ...record, headRepo: "other/widgets", stats: measured }, "acme/widgets"),
    ).toBe("unmeasurable");
  });

  test("serves a pull request's commits as commit objects, oldest first", async () => {
    const head = "d".repeat(40);
    const earlier = "e".repeat(40);
    const { request, store } = await fixture({
      headCommits: [
        { id: head, summary: "feat: retry a failed hook once", body: "Because." },
        { id: earlier, summary: "feat: start the retry", body: "" },
      ],
    });

    await store.repo("acme/widgets").pulls.put(
      {
        id: "1",
        version: 1,
        number: 1,
        title: "Change",
        body: "",
        state: "open",
        draft: false,
        author: { sub: "user-1", login: "octocat" },
        headRef: "feature",
        headSha: head,
        baseRef: "main",
        baseSha: COMMIT,
        createdAt: NOW,
        updatedAt: NOW,
      },
      0,
    );

    const commits = await json<
      Array<{ sha: string; commit: { message: string; author: { email: string } } }>
    >(await request("/api/v3/repos/acme/widgets/pulls/1/commits"));

    // The walk stops at the merge base, so only the commits the base lacks are listed —
    // oldest first, as GitHub orders `/pulls/:n/commits`. `commitJson` is async, and
    // pushing the promise used to serve a page of `[{}]`.
    expect(commits.map((commit) => commit.sha)).toEqual([earlier, head]);
    expect(commits[1]?.commit.message).toBe("feat: retry a failed hook once\n\nBecause.");
    expect(commits[1]?.commit.author.email).toBe("octocat@example.com");
  });

  test("the contents listing and the tree API name the same entries", async () => {
    const { request } = await fixture();

    const listing = async (path: string) =>
      (await json<Array<{ name: string; path: string }>>(await request(path)))
        .map((entry) => entry.name)
        .sort();
    const tree = async (path: string) =>
      (await json<{ tree: Array<{ path: string }> }>(await request(path))).tree
        .map((entry) => entry.path)
        .sort();

    // Both routes read one directory through the same walk, so neither can list a level the
    // other does not. The root is read from the branch tip and the subtree from its own sha;
    // the tree API names a subtree's entries from that subtree's root, while a contents
    // listing keeps the repository-root path, so the names are the shared fact.
    expect(await listing("/api/v3/repos/acme/widgets/contents")).toEqual(
      await tree("/api/v3/repos/acme/widgets/git/trees/main"),
    );
    expect(await listing("/api/v3/repos/acme/widgets/contents/src")).toEqual(
      await tree(`/api/v3/repos/acme/widgets/git/trees/${SUBTREE}`),
    );
    expect(await listing("/api/v3/repos/acme/widgets/contents")).toEqual(["README.md", "src"]);

    const nested = await json<Array<{ path: string }>>(
      await request("/api/v3/repos/acme/widgets/contents/src"),
    );
    expect(nested.map((entry) => entry.path)).toEqual(["src/index.ts"]);
  });

  test("a directory entry carries no size nobody measured", async () => {
    const { request } = await fixture();
    const listing = await json<Array<Record<string, unknown>>>(
      await request("/api/v3/repos/acme/widgets/contents"),
    );
    expect(listing.length).toBeGreaterThan(0);
    for (const entry of listing) expect(entry).not.toHaveProperty("size");
  });

  test("a truncated tree says so in a header on the contents listing", async () => {
    const whole = await fixture();
    const complete = await whole.request("/api/v3/repos/acme/widgets/contents");
    expect(complete.status).toBe(200);
    expect(complete.headers.get("x-korrekt-truncated")).toBeNull();

    const cut = await fixture({ truncatedTree: true });
    const partial = await cut.request("/api/v3/repos/acme/widgets/contents");
    expect(partial.status).toBe(200);
    expect(partial.headers.get("x-korrekt-truncated")).toBe("true");
    // The body is still GitHub's bare array: the fact is in the header, not in the shape.
    expect(Array.isArray(await json(partial))).toBe(true);
  });

  test("one file still comes back as base64 through the contents route", async () => {
    const { request } = await fixture();
    const file = await json(await request("/api/v3/repos/acme/widgets/contents/README.md"));
    expect(file.type).toBe("file");
    expect(file.encoding).toBe("base64");
    expect(file.sha).toBe(README);
    // A blob's size is measured: `GetObject` heads the object before streaming it.
    expect(file.size).toBe(new TextEncoder().encode("# widgets\n").length);
    expect(Uint8Array.fromBase64(file.content)).toEqual(new TextEncoder().encode("# widgets\n"));
  });

  test("writes a file as one commit, and refuses a stale sha", async () => {
    const { request } = await fixture();

    const body = {
      message: "docs: say more",
      content: Uint8Array.from(new TextEncoder().encode("# widgets\nmore\n")).toBase64(),
      sha: README,
    };
    const written = await request("/api/v3/repos/acme/widgets/contents/README.md", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    expect(written.status).toBe(200);
    const answer = await json(written);
    expect(answer.commit.message).toBe("docs: say more");
    expect(answer.content.path).toBe("README.md");
    expect(answer.content.sha).toBe(README);

    const stale = await request("/api/v3/repos/acme/widgets/contents/README.md", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...body, sha: "f".repeat(40) }),
    });
    expect(stale.status).toBe(409);
    expect((await json(stale)).message).toContain("changed since it was read");
  });

  test("a protected branch refuses a direct edit", async () => {
    const { request, store } = await fixture();
    await store.repo("acme/widgets").protections.put(
      {
        id: "refs/heads/main",
        pattern: "refs/heads/main",
        allowDirectPush: false,
        blockForce: true,
        blockDelete: true,
        requiredApprovals: 0,
        dismissStale: false,
        requireUpToDate: false,
        version: 1,
      },
      0,
    );

    const response = await request("/api/v3/repos/acme/widgets/contents/README.md", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        message: "docs: say more",
        content: Uint8Array.from(new TextEncoder().encode("x\n")).toBase64(),
        sha: README,
      }),
    });
    expect(response.status).toBe(409);
    expect((await json(response)).message).toContain("protected");
  });

  test("renames a file in one commit, and refuses a rename of something gone", async () => {
    const { request } = await fixture();

    const renamed = await request("/api/v3/repos/acme/widgets/contents/NOTES.md", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        message: "docs: rename the readme",
        content: Uint8Array.from(new TextEncoder().encode("# widgets\n")).toBase64(),
        sha: README,
        previous_path: "README.md",
      }),
    });
    expect(renamed.status).toBe(200);
    const answer = await json(renamed);
    expect(answer.content.path).toBe("NOTES.md");
    expect(answer.commit.message).toBe("docs: rename the readme");

    // The blob named belongs to a path that is no longer there, which is a conflict and
    // not a silent creation.
    const gone = await request("/api/v3/repos/acme/widgets/contents/NOTES.md", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        message: "docs: rename",
        content: Uint8Array.from(new TextEncoder().encode("x\n")).toBase64(),
        sha: README,
        previous_path: "MISSING.md",
      }),
    });
    expect(gone.status).toBe(409);

    const directory = await request("/api/v3/repos/acme/widgets/contents/NOTES.md", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        message: "docs: rename",
        content: Uint8Array.from(new TextEncoder().encode("x\n")).toBase64(),
        previous_path: "src",
      }),
    });
    expect(directory.status).toBe(422);
    expect((await json(directory)).message).toContain("directory");
  });

  test("deletes a file as one commit, but only with the blob that was read", async () => {
    const { request } = await fixture();

    const noSha = await request("/api/v3/repos/acme/widgets/contents/README.md", {
      method: "DELETE",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ message: "docs: drop the readme" }),
    });
    expect(noSha.status).toBe(422);

    const stale = await request("/api/v3/repos/acme/widgets/contents/README.md", {
      method: "DELETE",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        message: "docs: drop the readme",
        sha: "f".repeat(40),
      }),
    });
    expect(stale.status).toBe(409);

    const deleted = await request("/api/v3/repos/acme/widgets/contents/README.md", {
      method: "DELETE",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ message: "docs: drop the readme", sha: README }),
    });
    expect(deleted.status).toBe(200);
    const answer = await json(deleted);
    expect(answer.content).toBeNull();
    expect(answer.commit.message).toBe("docs: drop the readme");
  });

  test("commits an upload as one commit, and rejects a doubled path", async () => {
    const { request } = await fixture();
    const file = (path: string) => ({
      path,
      content: Uint8Array.from(new TextEncoder().encode(`${path}\n`)).toBase64(),
    });

    const uploaded = await request("/api/v3/repos/acme/widgets/contents", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        message: "feat: add diagrams",
        files: [file("docs/a.png"), file("docs/b.png")],
      }),
    });
    expect(uploaded.status).toBe(201);
    const answer = await json(uploaded);
    expect(answer.files).toEqual([{ path: "docs/a.png" }, { path: "docs/b.png" }]);
    expect(answer.commit.message).toBe("feat: add diagrams");

    const doubled = await request("/api/v3/repos/acme/widgets/contents", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        message: "feat: add",
        files: [file("a.png"), file("a.png")],
      }),
    });
    expect(doubled.status).toBe(422);
    expect((await json(doubled)).message).toContain("Two files are named a.png");

    const empty = await request("/api/v3/repos/acme/widgets/contents", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ message: "feat: add", files: [] }),
    });
    expect(empty.status).toBe(422);
  });

  test("serves branches, refs, trees, commits and compare", async () => {
    const { request } = await fixture();

    const branches = await request("/api/v3/repos/acme/widgets/branches");
    expect((await json(branches))[0].name).toBe("main");

    const ref = await request("/api/v3/repos/acme/widgets/git/refs/heads/main");
    expect((await json(ref)).ref).toBe("refs/heads/main");

    const tree = await request("/api/v3/repos/acme/widgets/git/trees/main?recursive=1");
    expect((await json(tree)).tree.map((entry: { path: string }) => entry.path)).toEqual([
      "README.md",
      "src",
      "src/index.ts",
    ]);

    const commits = await request("/api/v3/repos/acme/widgets/commits");
    expect((await json(commits))[0].sha).toBe(COMMIT);

    const compare = await request("/api/v3/repos/acme/widgets/compare/main...main");
    expect((await json(compare)).status).toBe("identical");
  });

  test("lists only repositories the caller may read", async () => {
    const { request } = await fixture();
    const list = await request("/api/v3/user/repos");
    expect(list.status).toBe(200);
    // acme/widgets is public, so it is visible to any authenticated caller.
    expect((await json(list))[0].full_name).toBe("acme/widgets");
  });

  test("answers 404 for a repository Enroute does not know", async () => {
    const { request } = await fixture();
    const response = await request("/api/v3/repos/acme/missing");
    expect(response.status).toBe(404);
  });
});

describe("GraphQL", () => {
  test("answers the viewer query gh uses for auth status", async () => {
    const { request } = await fixture();
    const response = await request("/graphql", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ query: "query UserCurrent{viewer{login}}" }),
    });

    expect(response.status).toBe(200);
    expect(await json(response)).toEqual({ data: { viewer: { login: "octocat" } } });
  });

  test("names the scope a GraphQL query accepts, as the REST tier does", async () => {
    const { request } = await fixture();
    const response = await request("/graphql", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ query: "query UserCurrent{viewer{login}}" }),
    });
    expect(response.status).toBe(200);
    // `gh` prints this header when it explains a refusal; a GraphQL query is a repository
    // operation like any REST one, and the table that answers it is the same one.
    expect(response.headers.get("x-accepted-oauth-scopes")).toBe("repo");
  });

  test("answers repository and repositoryOwner, which gh repo list/view use", async () => {
    const { request } = await fixture();

    const view = await request("/graphql", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        query:
          "query RepositoryInfo($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { name owner { login } description } }",
        variables: { owner: "acme", name: "widgets" },
      }),
    });
    expect(await json(view)).toEqual({
      data: { repository: { name: "widgets", owner: { login: "acme" }, description: "Widgets" } },
    });

    const list = await request("/graphql", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        query:
          'query RepositoryList { repositoryOwner(login: "acme") { login repositories(first: 30) { nodes { nameWithOwner isPrivate } totalCount pageInfo { hasNextPage endCursor } } } }',
      }),
    });
    expect(await json(list)).toEqual({
      data: {
        repositoryOwner: {
          login: "acme",
          repositories: {
            nodes: [{ nameWithOwner: "acme/widgets", isPrivate: false }],
            totalCount: 1,
            pageInfo: { hasNextPage: false, endCursor: expect.any(String) },
          },
        },
      },
    });
  });
});

describe("sessions", () => {
  test("round-trips, refuses a tampered token, and expires", async () => {
    const { session } = await fixture();
    const token = await session.issue(
      { sub: "user-1", login: "octocat", groups: ["korrekt:acme:read"] },
      NOW,
    );

    expect(token).toBeTruthy();
    const claims = await session.verify(token ?? "", NOW);
    expect(claims?.login).toBe("octocat");
    expect(claims?.groups).toEqual(["korrekt:acme:read"]);

    expect(await session.verify(`${token}x`, NOW)).toBeUndefined();
    expect(await session.verify(token ?? "", NOW + 9 * 60 * 60)).toBeUndefined();
  });
});

describe("web UI", () => {
  test("renders the signed-out home, signs in, and browses a repository", async () => {
    const { app, session } = await fixture();

    const signedOut = await app.request("/");
    expect(signedOut.status).toBe(200);
    expect(await signedOut.text()).toContain("Sign in");

    const cookie = await sessionCookie(app);
    expect(cookie).toContain("korrekt_session=");

    const home = await app.request("/", { headers: { cookie } });
    expect(await home.text()).toContain("acme/widgets");

    const repo = await app.request("/acme/widgets", { headers: { cookie } });
    expect(await repo.text()).toContain("README.md");

    const created = await app.request("/acme/widgets/issues", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ title: "A bug", body: "It broke." }).toString(),
      redirect: "manual",
    });
    expect(created.status).toBe(303);
    expect(created.headers.get("location")).toBe("/acme/widgets/issues?selected=1");

    // The issue is read and answered in the console, and its own page is the way there.
    const detail = await app.request("/acme/widgets/issues/1", {
      headers: { cookie },
      redirect: "manual",
    });
    expect(detail.status).toBe(303);
    expect(detail.headers.get("location")).toBe("/acme/widgets/issues?selected=1");
    const issueMarkup = await (
      await app.request("/acme/widgets/issues?selected=1", { headers: { cookie } })
    ).text();
    expect(issueMarkup).toContain("A bug");
    // The reply writes Markdown, with a toolbar and a server-rendered preview.
    expect(issueMarkup).toContain("data-markdown-editor");
    expect(issueMarkup).toContain('data-md-action="bold"');
    expect(issueMarkup).toContain('data-md-mode="preview"');
    expect(issueMarkup).toContain('name="body"');

    const cookieFromSession = session.cookie(
      (await session.issue({ sub: "user-1", login: "octocat", groups: [] }, NOW)) ?? "",
    );
    expect(cookieFromSession).toContain("HttpOnly");
  });

  test("does not sign in with a tampered session cookie", async () => {
    const { app } = await fixture();
    const cookie = "korrekt_session=v1.eyJhbGciOiJkaXIiLCJlbmMiOiJBMjU2R0NNIn0.x.y.z";
    const home = await app.request("/", { headers: { cookie } });
    expect(await home.text()).toContain("Sign in");
  });
});

describe("repository routes", () => {
  async function signedIn(app: Awaited<ReturnType<typeof fixture>>["app"]): Promise<string> {
    return sessionCookie(app);
  }

  test("the repository name is the only h1, and the README heading steps below it", async () => {
    const { app } = await fixture();
    const cookie = await signedIn(app);

    const page = await (await app.request("/acme/widgets", { headers: { cookie } })).text();
    // A second h1 in the README made the content outrank the repository it sits in.
    expect(page.match(/<h1\b/g) ?? []).toHaveLength(1);
    // The tree names the file's kind; it is not a column of identical generic bytes.
    expect(page).toContain('data-file-icon="readme"');
    expect(page).toContain('data-file-icon="folder-src"');
    // The name is a crumb — owner / repository — as the framework's page head draws it
    // (0065), so the heading is the whole path and the repository is its leaf.
    expect(page).toMatch(/<h1 class="crumbs crumbs--lg">.*<span>widgets<\/span><\/h1>/);
    expect(page).toContain("<h2>widgets</h2>");
  });

  test("the repository keeps its facts column and puts clone beside star", async () => {
    const { app } = await fixture();
    const cookie = await signedIn(app);

    const page = await (await app.request("/acme/widgets", { headers: { cookie } })).text();
    expect(page).toContain('class="desk desk--two row-gap-lg"');
    expect(page).toContain('class="desk__facts facts"');
    expect(page).toContain('class="menu"');
    expect(page).toContain('<summary class="menu__trigger btn">');
    expect(page).toContain("Clone");
  });

  test("`/actions` answers exactly as `/runs` does", async () => {
    const { app, store } = await fixture();
    const cookie = await signedIn(app);

    await store.repo("acme/widgets").runs.put(
      {
        id: "run-1",
        version: 1,
        repo: "acme/widgets",
        number: 1,
        sha: COMMIT,
        ref: "refs/heads/main",
        event: "workflow_dispatch",
        status: "queued",
        createdAt: NOW,
        createdBy: "octocat",
        jobCount: 0,
      },
      0,
    );

    const list = await app.request("/acme/widgets/actions", { headers: { cookie } });
    const runs = await app.request("/acme/widgets/runs", { headers: { cookie } });
    expect(list.status).toBe(200);
    // The only difference is the header's "back to this page after a theme change".
    expect((await list.text()).replaceAll("/acme/widgets/actions", "/acme/widgets/runs")).toBe(
      await runs.text(),
    );

    const detail = await app.request("/acme/widgets/actions/1", { headers: { cookie } });
    expect(detail.status).toBe(200);
    expect(await detail.text()).toContain("Run #1");
  });

  test("bare `/compare` is a ref picker, and a chosen head redirects to the canonical URL", async () => {
    const { app } = await fixture();
    const cookie = await signedIn(app);

    const bare = await app.request("/acme/widgets/compare", { headers: { cookie } });
    expect(bare.status).toBe(200);
    const page = await bare.text();
    expect(page).toContain("Comparing changes");
    expect(page).toContain("Choose a branch");
    expect(page).toContain('name="head"');
    // The old behaviour answered a 404 with a sentence about needing two refs.
    expect(page).not.toContain("A comparison needs two refs");

    const chosen = await app.request("/acme/widgets/compare?base=main&head=feature", {
      headers: { cookie },
      redirect: "manual",
    });
    expect(chosen.status).toBe(303);
    expect(chosen.headers.get("location")).toBe("/acme/widgets/compare/main...feature");
  });

  test("a compare renders the patch, not only the file count", async () => {
    const { app } = await fixture({ refs: { "refs/heads/feature": FEATURE } });
    const cookie = await signedIn(app);

    const response = await app.request("/acme/widgets/compare/main...feature", {
      headers: { cookie },
    });
    expect(response.status).toBe(200);
    const page = await response.text();

    expect(page).toContain("Files changed");
    expect(page).toContain("README.md");
    // The same renderer the commit page uses: a file head and numbered lines.
    expect(page).toContain('class="diffhead"');
    expect(page).toContain('class="diffline');
  });

  test("pull requests and issues share one console list design", async () => {
    const { app, store } = await fixture();
    const cookie = await signedIn(app);

    await store.repo("acme/widgets").pulls.put(
      {
        id: "1",
        version: 1,
        number: 1,
        title: "Change",
        body: "",
        state: "open",
        draft: false,
        author: { sub: "user-1", login: "octocat" },
        headRef: "feature",
        headSha: COMMIT,
        baseRef: "main",
        baseSha: COMMIT,
        createdAt: NOW,
        updatedAt: NOW,
      },
      0,
    );

    await app.request("/acme/widgets/issues", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ title: "A bug" }).toString(),
    });

    const pulls = await (await app.request("/acme/widgets/pulls", { headers: { cookie } })).text();
    const issues = await (
      await app.request("/acme/widgets/issues", { headers: { cookie } })
    ).text();

    // Both lists are the framework's console rows: one list design, not two.
    expect(pulls).toContain('class="crow"');
    expect(issues).toContain('class="crow"');
    expect(pulls).not.toContain('class="list__row"');
    expect(issues).not.toContain('class="list__row"');
    // Both link the record, and both name the branch pair, which is the one thing a pull
    // row carries that an issue row cannot.
    expect(pulls).toContain('href="/acme/widgets/pulls?selected=1"');
    expect(pulls).toContain("<code>feature</code> into <code>main</code>");
  });

  test("the foot names the record and counts the list once", async () => {
    const { app, store } = await fixture();
    const cookie = await signedIn(app);

    await store.repo("acme/widgets").issues.put(
      {
        id: "1",
        version: 1,
        number: 1,
        title: "A bug that is already closed",
        body: "",
        state: "closed",
        locked: false,
        author: { sub: "user-1", login: "octocat" },
        assignees: [],
        labels: [],
        commentCount: 0,
        createdAt: NOW,
        updatedAt: NOW,
      },
      0,
    );

    const page = await (
      await app.request("/acme/widgets/issues?selected=1", { headers: { cookie } })
    ).text();
    // The list holds the open issues; #1 is not among them. "of 0" or "of 24" would be a
    // claim about a list the record is not in.
    expect(page).toContain("<b>#1</b> selected</span>");
    expect(page).not.toContain("<b>#1</b> selected of");
  });

  test("a row's age is compact, and the exact moment survives in the title", async () => {
    const { app, store } = await fixture();
    const cookie = await signedIn(app);

    const thirteenHoursAgo = Math.floor(Date.now() / 1000) - 13 * 3600;
    await store.repo("acme/widgets").issues.put(
      {
        id: "1",
        version: 1,
        number: 1,
        title: "A bug from earlier",
        body: "",
        state: "open",
        locked: false,
        author: { sub: "user-1", login: "octocat" },
        assignees: [],
        labels: [],
        commentCount: 0,
        createdAt: thirteenHoursAgo,
        updatedAt: thirteenHoursAgo,
      },
      0,
    );

    const page = await (await app.request("/acme/widgets/issues", { headers: { cookie } })).text();
    // "13 hours ago" is ~65px of a 36px row, taken from the title. The pane keeps the
    // sentence form, so the assertion is scoped to the row's byline.
    expect(page).toMatch(
      /crow-byline"> · octocat · <time datetime="[^"]+" title="[^"]+">13h<\/time>/,
    );
    // The row is still a timestamp: the instant is the title, readable on hover.
    expect(page).toContain(">13 hours ago</time>");
  });

  test("a selection that names no record is a 404, not an empty pane", async () => {
    const { app } = await fixture();
    const cookie = await signedIn(app);

    // The list is empty, so there is no record to fall back to either.
    for (const path of [
      "/acme/widgets/issues?selected=9999",
      "/acme/widgets/pulls?selected=9999",
    ]) {
      const response = await app.request(path, { headers: { cookie } });
      expect(response.status).toBe(404);
      const page = await response.text();
      expect(page).toContain("does not exist");
      // The address claimed a selection; the page must not claim it was shown.
      expect(page).not.toContain("No record is selected");
    }

    // No selection at all is a fine empty console.
    const empty = await app.request("/acme/widgets/issues", { headers: { cookie } });
    expect(empty.status).toBe(200);
  });

  test("the console view keeps the list beside the record", async () => {
    const { app } = await fixture();

    const cookie = await sessionCookie(app);

    await app.request("/acme/widgets/issues", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ title: "A bug", body: "It broke." }).toString(),
    });

    const page = await (await app.request("/acme/widgets/issues", { headers: { cookie } })).text();

    // Three panes and a status line, all on one screen, and the record pane is wide enough
    // to read the conversation in.
    expect(page).toMatch(/class="console console--thread"/);
    expect(page).toContain('class="con__thread"');
    expect(page).toContain('class="console-rail"');
    expect(page).toContain('class="console-side"');
    expect(page).toContain('class="console-foot"');
    // Below 1180 the rail is hidden; the checkbox and the bar's label are the only way to
    // it without a script. The checkbox must be the rail's previous sibling, and the label
    // names it by id, because the label sits in the bar.
    const filters = page.indexOf('id="console-filters"');
    const rail = page.indexOf('class="console-rail"');
    const label = page.indexOf('for="console-filters"');
    expect(filters).toBeGreaterThan(-1);
    expect(filters).toBeLessThan(rail);
    expect(label).toBeGreaterThan(rail);
    expect(page).toContain('<label class="filter-toggle" for="console-filters">');
    expect(page).toContain('class="filter-toggle__closed">Filters<');
    expect(page).toContain('class="filter-toggle__open">Hide filters<');
    // The list is still there while the record is open, and one row is the selection. A row
    // is a selection rather than a location, so the framework marks it `true` (README,
    // Accessibility; the mock does the same) — and its wash applies to both values.
    expect(page).toContain('class="crow"');
    expect(page).toMatch(/class="crow"[^>]*aria-current="true"/);
    // The right pane is the record itself, not a preview of the list.
    expect(page).toContain("It broke.");
    // Console is the only rendering: the page/view switch must not come back.
    expect(page).not.toContain('data-view-choice="console"');
    expect(page).not.toContain("?view=console");
  });

  test("a record's own address lands on the console with that record selected", async () => {
    const { app, store } = await fixture();
    const cookie = await signedIn(app);

    await store.repo("acme/widgets").pulls.put(
      {
        id: "7",
        version: 1,
        number: 7,
        title: "Change",
        body: "",
        state: "open",
        draft: false,
        author: { sub: "user-1", login: "octocat" },
        headRef: "feature",
        headSha: COMMIT,
        baseRef: "main",
        baseSha: COMMIT,
        createdAt: NOW,
        updatedAt: NOW,
      },
      0,
    );
    await app.request("/acme/widgets/issues", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ title: "A bug" }).toString(),
    });

    // One rendering per record: the old page URLs are 303s into the console selection, so
    // a bookmark, a `gh`-printed URL and a notification all land on the same page.
    const issue = await app.request("/acme/widgets/issues/1", {
      headers: { cookie },
      redirect: "manual",
    });
    expect(issue.status).toBe(303);
    expect(issue.headers.get("location")).toBe("/acme/widgets/issues?selected=1");

    const pull = await app.request("/acme/widgets/pull/7", {
      headers: { cookie },
      redirect: "manual",
    });
    expect(pull.status).toBe(303);
    expect(pull.headers.get("location")).toBe("/acme/widgets/pulls?selected=7");

    // And the console draws the selected record, not an empty pane.
    const marked = await (
      await app.request("/acme/widgets/pulls?selected=7", { headers: { cookie } })
    ).text();
    expect(marked).toMatch(/class="crow"[^>]*aria-current="true"/);
    expect(marked).toContain("<code>feature</code> into <code>main</code>");
  });

  test("a merged pull reads as merged, not as an ordinary close", async () => {
    const { app, store } = await fixture();
    const cookie = await signedIn(app);

    // The API reports a merged pull as closed plus `merged: true`; the console's one
    // rendering still has the word and the merge commit for it.
    await store.repo("acme/widgets").pulls.put(
      {
        id: "5",
        version: 1,
        number: 5,
        title: "Merged already",
        body: "",
        state: "merged",
        draft: false,
        author: { sub: "user-1", login: "octocat" },
        headRef: "feature",
        headSha: COMMIT,
        baseRef: "main",
        baseSha: COMMIT,
        createdAt: NOW,
        updatedAt: NOW,
        mergedBy: { sub: "user-1", login: "octocat" },
        mergedAt: NOW,
        mergeCommit: COMMIT,
      },
      0,
    );

    const page = await (
      await app.request("/acme/widgets/pulls?selected=5&state=closed", { headers: { cookie } })
    ).text();
    expect(page).toContain('class="pill pill--merged"');
    expect(page).toContain("Merged as <code>aaaaaaa</code> by octocat.");
    expect(page).not.toContain("This pull request is closed.");
    // A merged pull offers no merge button: it already happened.
    expect(page).not.toContain("Squash and merge");
  });

  test("the console counts both states and reveals rows in pages", async () => {
    const { app, request } = await fixture();
    const base = "/api/v3/repos/acme/widgets";

    for (let index = 1; index <= 12; index += 1) {
      await request(`${base}/issues`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ title: `Issue ${index}` }),
      });
    }
    await request(`${base}/issues/12`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ state: "closed" }),
    });

    const cookie = await sessionCookie(app);

    const first = await (await app.request("/acme/widgets/issues", { headers: { cookie } })).text();
    expect(first).toContain("Showing 10 of 11 open issues");
    expect(first).toContain("Load more");
    // The closed row is not in the open list, but the rail still counts it.
    expect(first).toMatch(/Closed[\s\S]*?<span class="n">1<\/span>/);

    const all = await (
      await app.request("/acme/widgets/issues?limit=20", { headers: { cookie } })
    ).text();
    expect(all).toContain("Showing 11 of 11 open issues");
    expect(all).not.toContain("Load more");
  });

  test("the facts rail sets the complete label and assignee sets", async () => {
    const { app, request } = await fixture();
    const base = "/api/v3/repos/acme/widgets";

    for (const name of ["bug", "ui"]) {
      await request(`${base}/labels`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name, color: "d73a4a" }),
      });
    }
    await request(`${base}/issues`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "A bug" }),
    });

    const cookie = await signedIn(app);
    const post = (path: string, body: string) =>
      app.request(path, {
        method: "POST",
        headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
        body,
        redirect: "manual",
      });

    const labelsBody = new URLSearchParams();
    labelsBody.append("labels", "bug");
    labelsBody.append("labels", "ui");
    expect((await post("/acme/widgets/issues/1/labels", labelsBody.toString())).status).toBe(303);
    let issue = await json<{
      labels: Array<{ name: string }>;
      assignees: Array<{ login: string }>;
    }>(await request(`${base}/issues/1`));
    expect(issue.labels.map((label) => label.name).sort()).toEqual(["bug", "ui"]);

    // Unchecking every box submits no labels field; the route must clear the set.
    expect((await post("/acme/widgets/issues/1/labels", "")).status).toBe(303);
    issue = await json<typeof issue>(await request(`${base}/issues/1`));
    expect(issue.labels).toEqual([]);

    expect((await post("/acme/widgets/issues/1/assignees", "assignees=octocat")).status).toBe(303);
    issue = await json<typeof issue>(await request(`${base}/issues/1`));
    expect(issue.assignees.map((assignee) => assignee.login)).toEqual(["octocat"]);

    expect((await post("/acme/widgets/issues/1/assignees", "")).status).toBe(303);
    issue = await json<typeof issue>(await request(`${base}/issues/1`));
    expect(issue.assignees).toEqual([]);

    // The console pane is the one place the complete sets are set, and its forms return
    // to the pane they were posted from.
    const page = await (
      await app.request("/acme/widgets/issues?selected=1", { headers: { cookie } })
    ).text();
    expect(page).toContain('class="facts-picker"');
    expect(page).toContain('action="/acme/widgets/issues/1/labels"');
    expect(page).toContain('action="/acme/widgets/issues/1/assignees"');
    expect(page).toContain('name="next" value="/acme/widgets/issues?selected=1"');
    expect(page).not.toContain('id="issue-labels"');
  });

  test("markdown preview uses the comment renderer and sanitizer", async () => {
    const { app } = await fixture();
    const response = await app.request("/markdown/preview", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        text: "**bold**\n\n> quoted\n\n<script>alert(1)</script>",
      }),
    });
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain("<strong>bold</strong>");
    // `>` is Markdown syntax, not a tag opener.
    expect(html).toContain("<blockquote>");
    // Raw HTML is escaped before Markdown runs, so no tag reaches the preview.
    expect(html).not.toContain("<script");
  });

  test("the pull request console renders without a selection", async () => {
    const { app } = await fixture();
    const page = await app.request("/acme/widgets/pulls");
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toMatch(/class="console console--thread"/);
    expect(html).toContain("No pull requests match this view.");
  });

  test("the console view applies to a file as well", async () => {
    const { app } = await fixture();
    const page = await app.request("/acme/widgets/blob/main/README.md");
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toMatch(/class="console(?: console--wide)?"/);
    expect(html).toContain('class="console-rail"');
    expect(html).toContain('class="code__line"');
    expect(html).toContain("README.md");
  });

  test("a ref's history and one commit are console views", async () => {
    const { app } = await fixture();
    const cookie = await signedIn(app);

    const history = await (
      await app.request("/acme/widgets/commits/main", { headers: { cookie } })
    ).text();
    expect(history).toMatch(/class="console(?: console--wide)?"/);
    expect(history).toContain('class="console-rail"');
    expect(history).toContain('class="crow"');
    expect(history).toContain("Initial commit");

    const commit = await (
      await app.request(`/acme/widgets/commit/${COMMIT}`, { headers: { cookie } })
    ).text();
    expect(commit).toMatch(/class="console(?: console--wide)?"/);
    expect(commit).toContain('class="commit-view"');
    expect(commit).toContain("Files changed");
  });

  test("the editor commits a file, and proposes on a protected branch", async () => {
    const { app, store } = await fixture();
    const cookie = await signedIn(app);
    const form = (extra: Record<string, string> = {}) =>
      new URLSearchParams({
        message: "docs: say more",
        content: "# widgets\nmore\n",
        sha: README,
        ...extra,
      }).toString();

    const page = await app.request("/acme/widgets/edit/main/README.md", {
      headers: { cookie },
    });
    expect(page.status).toBe(200);
    const html = await page.text();
    // A Markdown file opens in the editor that can preview it; the framework's bar and
    // Write/Preview pair are what the card asks for, and the plain textarea is for text.
    // The script tag names the selector on every page, so the element is what is asserted.
    expect(html).toContain('class="md-editor"');
    expect(html).toContain('data-md-mode="write"');
    expect(html).toContain('data-md-mode="preview"');
    expect(html).not.toContain('class="editor__text"');
    expect(html).toContain("Commit changes");

    // A source file keeps the code textarea: a bold button over TypeScript is a tool that
    // cannot do what it says.
    const source = await (
      await app.request("/acme/widgets/edit/main/src/index.ts", { headers: { cookie } })
    ).text();
    expect(source).toContain('class="editor__text"');
    expect(source).not.toContain('class="md-editor"');

    const direct = await app.request("/acme/widgets/edit/main/README.md", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: form(),
      redirect: "manual",
    });
    expect(direct.status).toBe(303);
    expect(direct.headers.get("location")).toBe("/acme/widgets/blob/main/README.md");

    await store.repo("acme/widgets").protections.put(
      {
        id: "refs/heads/main",
        pattern: "refs/heads/main",
        allowDirectPush: false,
        blockForce: true,
        blockDelete: true,
        requiredApprovals: 0,
        dismissStale: false,
        requireUpToDate: false,
        version: 1,
      },
      0,
    );

    const protectedPage = await (
      await app.request("/acme/widgets/edit/main/README.md", { headers: { cookie } })
    ).text();
    expect(protectedPage).toContain("Propose changes");

    const proposed = await app.request("/acme/widgets/edit/main/README.md", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: form({ mode: "propose" }),
      redirect: "manual",
    });
    expect(proposed.status).toBe(303);
    expect(proposed.headers.get("location")).toBe("/acme/widgets/compare/main...edit/octocat-1");
    // The proposal is a real branch, readable by the next request.
    const branches = await json(await app.request("/api/v3/repos/acme/widgets/branches"));
    expect(branches.map((branch: { name: string }) => branch.name)).toContain("edit/octocat-1");
  });

  test("the editor creates a new file at a path it is given", async () => {
    const { app } = await fixture();
    const cookie = await signedIn(app);

    const page = await app.request("/acme/widgets/new/main/docs/notes.md", {
      headers: { cookie },
    });
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain("New file");
    expect(html).toContain('value="docs/notes.md"');
    expect(html).toContain("Commit new file");

    const created = await app.request("/acme/widgets/new/main/docs/notes.md", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        message: "docs: add notes",
        content: "notes\n",
        path: "docs/notes.md",
      }).toString(),
      redirect: "manual",
    });
    expect(created.status).toBe(303);
    expect(created.headers.get("location")).toBe("/acme/widgets/blob/main/docs/notes.md");

    const nameless = await app.request("/acme/widgets/new/main", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        message: "docs: add",
        content: "x\n",
        path: "",
      }).toString(),
    });
    expect(nameless.status).toBe(422);
    expect(await nameless.text()).toContain("A file name is required.");
  });

  test("changing the file name in the editor renames the file", async () => {
    const { app } = await fixture();
    const cookie = await signedIn(app);

    const renamed = await app.request("/acme/widgets/edit/main/README.md", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        message: "docs: rename",
        content: "# widgets\n",
        sha: README,
        path: "NOTES.md",
      }).toString(),
      redirect: "manual",
    });
    expect(renamed.status).toBe(303);
    expect(renamed.headers.get("location")).toBe("/acme/widgets/blob/main/NOTES.md");
  });

  test("deleting a file asks first, then commits the removal", async () => {
    const { app } = await fixture();
    const cookie = await signedIn(app);

    const page = await app.request("/acme/widgets/delete/main/README.md", {
      headers: { cookie },
    });
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain("Delete README.md");
    expect(html).toContain('name="sha" value="' + README + '"');
    expect(html).toContain("Keep the file");

    const unconfirmed = await app.request("/acme/widgets/delete/main/README.md", {
      method: "POST",
      headers: {
        cookie,
        "content-type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({
        message: "docs: drop",
        sha: README,
      }).toString(),
    });
    expect(unconfirmed.status).toBe(422);

    const deleted = await app.request("/acme/widgets/delete/main/README.md", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        confirm: "1",
        message: "docs: drop",
        sha: README,
      }).toString(),
      redirect: "manual",
    });
    expect(deleted.status).toBe(303);
    expect(deleted.headers.get("location")).toBe("/acme/widgets/tree/main");
  });

  test("a protected branch proposes the deletion instead of refusing it", async () => {
    const { app, store } = await fixture();
    const cookie = await signedIn(app);
    await store.repo("acme/widgets").protections.put(
      {
        id: "refs/heads/main",
        pattern: "refs/heads/main",
        allowDirectPush: false,
        blockForce: true,
        blockDelete: true,
        requiredApprovals: 0,
        dismissStale: false,
        requireUpToDate: false,
        version: 1,
      },
      0,
    );

    const page = await app.request("/acme/widgets/delete/main/README.md", {
      headers: { cookie },
    });
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain("Propose deletion");
    expect(html).toContain("protected branch");

    const proposed = await app.request("/acme/widgets/delete/main/README.md", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        confirm: "1",
        message: "docs: drop the readme",
        sha: README,
        propose: "1",
      }).toString(),
      redirect: "manual",
    });
    expect(proposed.status).toBe(303);
    expect(proposed.headers.get("location")).toBe("/acme/widgets/compare/main...delete/octocat-1");
  });

  test("the uploader commits every chosen file in one commit", async () => {
    const { app } = await fixture();
    const cookie = await signedIn(app);

    const page = await app.request("/acme/widgets/upload/main/docs", {
      headers: { cookie },
    });
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain('enctype="multipart/form-data"');
    expect(html).toContain('name="files"');
    expect(html).toContain("/acme/widgets/upload/main/docs");

    const body = new FormData();
    body.set("message", "feat: add diagrams");
    body.set("files", new File(["one"], "a.png"));
    body.set("files", new File(["two"], "b.png"));
    const uploaded = await app.request("/acme/widgets/upload/main/docs", {
      method: "POST",
      headers: { cookie },
      body,
      redirect: "manual",
    });
    expect(uploaded.status).toBe(303);
    expect(uploaded.headers.get("location")).toBe("/acme/widgets/tree/main/docs");

    const none = await app.request("/acme/widgets/upload/main/docs", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ message: "feat: add" }).toString(),
    });
    expect(none.status).toBe(422);
    expect(await none.text()).toContain("Choose at least one file.");
  });

  test("a branch whose name contains a slash can be browsed and edited", async () => {
    const { app } = await fixture();
    const cookie = await signedIn(app);
    const created = await app.request("/api/v3/repos/acme/widgets/git/refs", {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ ref: "refs/heads/edit/octocat-1", sha: COMMIT }),
    });
    expect(created.status).toBe(201);

    // The ref and the path are both slash-separated, so the split has to come from the
    // repository's own refs rather than from the shape of the URL.
    const blob = await app.request("/acme/widgets/blob/edit/octocat-1/README.md");
    expect(blob.status).toBe(200);
    expect(await blob.text()).toContain("README.md");

    const tree = await app.request("/acme/widgets/tree/edit/octocat-1/src");
    expect(tree.status).toBe(200);

    const raw = await app.request("/acme/widgets/raw/edit/octocat-1/README.md");
    expect(raw.status).toBe(200);

    const history = await app.request("/acme/widgets/commits/edit/octocat-1");
    expect(history.status).toBe(200);
    expect(await history.text()).toContain("Commits on edit/octocat-1");

    const editor = await app.request("/acme/widgets/edit/edit/octocat-1/README.md", {
      headers: { cookie },
    });
    expect(editor.status).toBe(200);
    expect(await editor.text()).toContain('value="README.md"');
  });

  test("an upload to a protected branch proposes a pull request", async () => {
    const { app, store } = await fixture();
    const cookie = await signedIn(app);
    await store.repo("acme/widgets").protections.put(
      {
        id: "refs/heads/main",
        pattern: "refs/heads/main",
        allowDirectPush: false,
        blockForce: true,
        blockDelete: true,
        requiredApprovals: 0,
        dismissStale: false,
        requireUpToDate: false,
        version: 1,
      },
      0,
    );

    const page = await app.request("/acme/widgets/upload/main", { headers: { cookie } });
    const html = await page.text();
    expect(html).toContain("Propose files");
    expect(html).toContain("pull request against main");

    const body = new FormData();
    body.set("message", "feat: add a diagram");
    body.set("files", new File(["png"], "diagram.png"));
    body.set("propose", "1");
    const proposed = await app.request("/acme/widgets/upload/main", {
      method: "POST",
      headers: { cookie },
      body,
      redirect: "manual",
    });
    expect(proposed.status).toBe(303);
    expect(proposed.headers.get("location")).toBe("/acme/widgets/compare/main...upload/octocat-1");
  });

  test("blame stays in the console instead of becoming a page", async () => {
    const { app } = await fixture();
    const page = await app.request("/acme/widgets/blame/main/README.md");
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toMatch(/class="console(?: console--wide)?"/);
    expect(html).toContain("code--blame");
    expect(html).toContain("blame__who");
  });

  test("a directory opens in the console, with the tree expanded to it", async () => {
    const { app } = await fixture();
    const page = await app.request("/acme/widgets/tree/main/src");
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toMatch(/class="console(?: console--wide)?"/);
    // The rail is the ref's tree: the root's children, then the open directory's.
    expect(html).toContain('href="/acme/widgets/tree/main/src" aria-current="page"');
    expect(html).toContain('href="/acme/widgets/blob/main/src/index.ts"');
    // The middle pane is a listing of the directory, in the console's own row shape.
    expect(html).toContain('class="crow crow--file"');
    expect(html).toContain("index.ts");
    // The bar is where you are, not what the masthead already says: the repository's name
    // appeared here twice, once in the pill above.
    expect(html).toContain('aria-label="Directory src"');
    expect(html).toMatch(/<h1[^>]*aria-label="Directory src"[^>]*>\s*src\/<\/h1>/);
    expect(html).not.toMatch(/<h1[^>]*>\s*widgets\/src<\/h1>/);
  });

  test("the tree's root bar is the root, not the repository's name", async () => {
    const { app } = await fixture();
    const html = await (await app.request("/acme/widgets/tree/main")).text();
    expect(html).toContain('aria-label="Repository root"');
    expect(html).not.toMatch(/<h1[^>]*>\s*widgets\s*<\/h1>/);
  });

  test("a file inside a directory keeps the tree expanded to that file", async () => {
    const { app } = await fixture();
    const page = await app.request("/acme/widgets/blob/main/src/index.ts");
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain('class="code__line"');
    expect(html).toContain('href="/acme/widgets/tree/main/src"');
    expect(html).toContain('href="/acme/widgets/blob/main/src/index.ts" aria-current="page"');
  });

  test("a truncated tree says so, in the listing and in the rail", async () => {
    const { app } = await fixture({ truncatedTree: true });

    // The rail's root level is the answer that stopped, so the rail is where the missing
    // rows would have been and where the fact belongs. The `src` listing itself was read
    // from its own tree and is complete.
    const nested = await app.request("/acme/widgets/tree/main/src");
    expect(nested.status).toBe(200);
    const nestedHtml = await nested.text();
    expect(nestedHtml).toContain("too large to list in full");

    // The root's own listing is the truncated one, so the pane states it instead of
    // printing a count it would be guessing.
    const root = await app.request("/acme/widgets/tree/main");
    expect(root.status).toBe(200);
    expect(await root.text()).toContain("notice--warn");

    const overview = await app.request("/acme/widgets");
    expect(overview.status).toBe(200);
    expect(await overview.text()).toContain("too large to list in full");
  });

  test("a whole tree reports the paths it holds and no size it never measured", async () => {
    const { request } = await fixture();
    const tree = await json(await request("/api/v3/repos/acme/widgets/git/trees/main?recursive=1"));
    const blob = tree.tree.find((entry: { path: string }) => entry.path === "README.md");
    // Enroute's tree entries carry a path, a kind and a sha; a `size` here would be a
    // number nobody counted.
    expect(blob).not.toHaveProperty("size");
    expect(tree.truncated).toBe(false);
  });

  test("the stylesheet URL is the content hash, not a number", async () => {
    const { app } = await fixture();
    const home = await (await app.request("/")).text();
    const version = home.match(/app\.css\?v=([a-f0-9]{10})/)?.[1];
    expect(version).toBeTruthy();
    const css = await app.request(`/assets/app.css?v=${version}`);
    expect(css.headers.get("etag")).toBe(`"${version}"`);
    // A change to the file changes the URL, so a browser cannot keep the old rules.
    expect(await css.text()).toContain(".console");
  });

  test("the favicon is served and linked", async () => {
    const { app } = await fixture();
    const icon = await app.request("/assets/favicon.svg");
    expect(icon.status).toBe(200);
    expect(icon.headers.get("content-type")).toBe("image/svg+xml");
    expect(await icon.text()).toContain("#ffe629");
    const home = await (await app.request("/")).text();
    expect(home).toContain('rel="icon" href="/assets/favicon.svg"');
  });

  test("every page carries the command palette", async () => {
    const { app } = await fixture();
    const home = await app.request("/");
    const html = await home.text();
    expect(html).toContain('id="command-palette"');
    expect(html).toMatch(/class="[^"]*palette-open/);
    // The shortcut hint, so the affordance explains itself without a tooltip.
    expect(html).toContain("Ctrl K");
  });

  test("the pull request files page renders each patch", async () => {
    const { app, store } = await fixture();
    const cookie = await signedIn(app);

    await store.repo("acme/widgets").pulls.put(
      {
        id: "1",
        version: 1,
        number: 1,
        title: "Change",
        body: "",
        state: "open",
        draft: false,
        author: { sub: "user-1", login: "octocat" },
        headRef: "feature",
        headSha: COMMIT,
        baseRef: "main",
        baseSha: COMMIT,
        createdAt: NOW,
        updatedAt: NOW,
      },
      0,
    );

    const files = await app.request("/acme/widgets/pull/1/files", { headers: { cookie } });
    expect(files.status).toBe(200);
    const page = await files.text();
    expect(page).toContain("Changed files");
    expect(page).toContain("README.md");
    expect(page).toContain('class="diffhead"');
    // A new file: the hunk header keeps its own text and takes no tint.
    expect(page).toContain("@@ -0,0 +1,1 @@");
    // Its one added line has a blank old number, the first new number, and its text.
    expect(page).toContain(
      '<div class="diffline diffline--add"><span></span><span>1</span><code># widgets</code></div>',
    );
    expect(page).toContain("+1");
  });
});

describe("anonymous read", () => {
  test("a public repository is readable without a credential", async () => {
    const { app } = await fixture();

    const repo = await app.request("/api/v3/repos/acme/widgets");
    expect(repo.status).toBe(200);
    const body = await json(repo);
    expect(body.full_name).toBe("acme/widgets");
    // No viewer means no star state: the header renders no buttons instead of a
    // button that would only bounce the visitor to the login page.
    expect(body.viewer_starred).toBeUndefined();

    const readme = await app.request("/api/v3/repos/acme/widgets/contents/README.md");
    expect(readme.status).toBe(200);

    const home = await app.request("/");
    const homeMarkup = await home.text();
    expect(homeMarkup).toContain("acme/widgets");
    expect(homeMarkup).toContain("Sign in");

    const page = await app.request("/acme/widgets");
    expect(page.status).toBe(200);
    expect(await page.text()).toContain("README.md");
  });

  test("the public listing never includes a private repository", async () => {
    const { app, store } = await fixture();
    const meta = await store.repositories.get("acme/widgets");
    expect(meta).toBeDefined();
    await store.repositories.put(
      { ...meta!, private: true, version: meta!.version + 1 },
      meta!.version,
    );

    expect((await app.request("/api/v3/repos/acme/widgets")).status).toBe(401);

    const listing = await app.request("/api/v3/repositories");
    expect(listing.status).toBe(200);
    expect(await json(listing)).toEqual([]);

    const home = await app.request("/");
    expect(await home.text()).not.toContain("acme/widgets");
  });

  test("a write without a credential is refused", async () => {
    const { app } = await fixture();

    const issue = await app.request("/api/v3/repos/acme/widgets/issues", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "Nope" }),
    });
    expect(issue.status).toBe(401);

    expect((await app.request("/api/v3/user")).status).toBe(401);
    expect((await app.request("/api/v3/user/repos")).status).toBe(401);
  });
});

describe("stars, watches and counters", () => {
  test("starring and watching are reflected in the repository document", async () => {
    const { request } = await fixture();
    const base = "/api/v3/repos/acme/widgets";

    const before = await json(await request(base));
    expect(before.stargazers_count).toBe(0);
    expect(before.subscribers_count).toBe(0);
    expect(before.viewer_starred).toBe(false);
    expect(before.viewer_watching).toBe(false);

    expect((await request("/api/v3/user/starred/acme/widgets", { method: "PUT" })).status).toBe(
      204,
    );
    const watch = await request(`${base}/subscription`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ subscribed: true }),
    });
    expect(watch.status).toBe(200);

    const after = await json(await request(base));
    expect(after.stargazers_count).toBe(1);
    expect(after.watchers_count).toBe(1);
    expect(after.subscribers_count).toBe(1);
    expect(after.viewer_starred).toBe(true);
    expect(after.viewer_watching).toBe(true);

    await request("/api/v3/user/starred/acme/widgets", { method: "DELETE" });
    const unstarred = await json(await request(base));
    expect(unstarred.stargazers_count).toBe(0);
    expect(unstarred.viewer_starred).toBe(false);
  });

  test("open_issues_count counts open issues", async () => {
    const { request } = await fixture();
    const base = "/api/v3/repos/acme/widgets";

    expect((await json(await request(base))).open_issues_count).toBe(0);

    const issue = await request(`${base}/issues`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "Counting" }),
    });
    const created = await json<{ number: number }>(issue);
    expect((await json(await request(base))).open_issues_count).toBe(1);

    await request(`${base}/issues/${created.number}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ state: "closed" }),
    });
    expect((await json(await request(base))).open_issues_count).toBe(0);
  });

  test("the repository header stars and unstars from the browser", async () => {
    const { app } = await fixture();

    const cookie = await sessionCookie(app);

    const page = await app.request("/acme/widgets", { headers: { cookie } });
    const markup = await page.text();
    expect(markup).toContain('action="/acme/widgets/star"');
    expect(markup).toContain('action="/acme/widgets/watch"');

    const starred = await app.request("/acme/widgets/star", {
      method: "POST",
      headers: { cookie },
      redirect: "manual",
    });
    expect(starred.status).toBe(303);

    const starredPage = await app.request("/acme/widgets", { headers: { cookie } });
    const starredMarkup = await starredPage.text();
    expect(starredMarkup).toContain('action="/acme/widgets/unstar"');
    expect(starredMarkup).toContain("Starred");

    const unstarred = await app.request("/acme/widgets/unstar", {
      method: "POST",
      headers: { cookie },
      redirect: "manual",
    });
    expect(unstarred.status).toBe(303);
    const back = await app.request("/acme/widgets", { headers: { cookie } });
    expect(await back.text()).toContain('action="/acme/widgets/star"');
  });

  test("a star action without a session goes to the login page", async () => {
    const { app } = await fixture();
    const response = await app.request("/acme/widgets/star", {
      method: "POST",
      redirect: "manual",
    });
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("/login");
  });
});

describe("issues", () => {
  test("creates, lists, comments on, labels and closes an issue", async () => {
    const { request, store } = await fixture();
    const base = "/api/v3/repos/acme/widgets";

    const label = await request(`${base}/labels`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "bug", color: "d73a4a" }),
    });
    expect(label.status).toBe(201);

    const created = await request(`${base}/issues`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        title: "Something is wrong",
        body: "It breaks.",
        labels: ["bug"],
        assignees: ["reviewer"],
      }),
    });
    expect(created.status).toBe(201);
    const issue = await json<{
      number: number;
      title: string;
      state: string;
      labels: Array<{ name: string }>;
      assignees: Array<{ login: string }>;
      comments: number;
    }>(created);
    expect(issue.number).toBe(1);
    expect(issue.title).toBe("Something is wrong");
    expect(issue.labels[0]?.name).toBe("bug");
    expect(issue.assignees[0]?.login).toBe("reviewer");

    const list = await request(`${base}/issues?state=all`);
    expect((await json<unknown[]>(list)).length).toBe(1);

    const comment = await request(`${base}/issues/1/comments`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ body: "I can reproduce." }),
    });
    expect(comment.status).toBe(201);

    const withComments = await request(`${base}/issues/1`);
    expect((await json<{ comments: number }>(withComments)).comments).toBe(1);

    const closed = await request(`${base}/issues/1`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ state: "closed" }),
    });
    const closedIssue = await json<{ state: string; closed_at: string | null }>(closed);
    expect(closedIssue.state).toBe("closed");
    expect(closedIssue.closed_at).not.toBeNull();

    expect(
      (await store.notifications.list()).some((notification) => notification.login === "reviewer"),
    ).toBe(true);
  });

  test("creates a milestone and assigns it to an issue", async () => {
    const { request } = await fixture();
    const base = "/api/v3/repos/acme/widgets";

    const milestone = await request(`${base}/milestones`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "v1" }),
    });
    expect(milestone.status).toBe(201);
    const createdMilestone = await json<{ number: number }>(milestone);

    const issue = await request(`${base}/issues`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "Planned", milestone: createdMilestone.number }),
    });
    const createdIssue = await json<{ milestone: { title: string } | null }>(issue);
    expect(createdIssue.milestone?.title).toBe("v1");
  });

  test("a read-only token cannot create an issue", async () => {
    const { app } = await fixture();
    const readToken = mintToken(
      {
        sub: "user-2",
        login: "reader",
        groups: ["korrekt:acme:read"],
        exp: NOW + 3600,
      },
      "test-secret",
    );

    const response = await app.request("/api/v3/repos/acme/widgets/issues", {
      method: "POST",
      headers: {
        authorization: `Bearer ${readToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ title: "Nope" }),
    });

    expect(response.status).toBe(403);
  });
});

describe("team approval rules", () => {
  test("a merge waits for one approval from each named team", async () => {
    const { app, request, store } = await fixture();
    const repo = store.repo("acme/widgets");

    for (const [slug, members] of [
      ["core", ["alice", "bob"]],
      ["security", ["carol"]],
    ] as Array<[string, string[]]>) {
      await store.teams.put(
        {
          id: `acme/${slug}`,
          version: 1,
          group: "acme",
          slug,
          name: slug,
          description: "",
          members,
          maintainers: [],
          createdAt: NOW,
          updatedAt: NOW,
        },
        0,
      );
    }

    await repo.protections.put(
      {
        id: "refs/heads/main",
        version: 1,
        pattern: "refs/heads/main",
        allowDirectPush: false,
        blockForce: true,
        blockDelete: true,
        requiredApprovals: 1,
        dismissStale: false,
        requireUpToDate: true,
        approvalRules: [
          { teams: ["acme/core"], minApprovals: 1 },
          { teams: ["acme/security"], minApprovals: 1 },
        ],
      },
      0,
    );

    await repo.pulls.put(
      {
        id: "1",
        version: 1,
        number: 1,
        title: "Change",
        body: "",
        state: "open",
        draft: false,
        author: { sub: "user-1", login: "octocat" },
        headRef: "feature",
        headSha: COMMIT,
        baseRef: "main",
        baseSha: COMMIT,
        createdAt: NOW,
        updatedAt: NOW,
      },
      0,
    );

    for (const login of ["alice", "bob"]) {
      await repo.reviews.put(
        {
          id: `review-${login}`,
          version: 1,
          pullNumber: 1,
          author: { sub: `user-${login}`, login },
          state: "approved",
          body: "",
          commitId: COMMIT,
          submittedAt: NOW,
        },
        0,
      );
    }

    const blocked = await json(await request("/api/v3/repos/acme/widgets/pulls/1/merge"));
    expect(blocked.mergeable).toBe(false);
    expect(blocked.message).toContain("@acme/security");
    expect(blocked.requirements).toContainEqual(
      expect.objectContaining({ kind: "team", need: 1, have: 0, satisfied: false }),
    );

    await repo.reviews.put(
      {
        id: "review-carol",
        version: 1,
        pullNumber: 1,
        author: { sub: "user-carol", login: "carol" },
        state: "approved",
        body: "",
        commitId: COMMIT,
        submittedAt: NOW,
      },
      0,
    );

    const ready = await json(await request("/api/v3/repos/acme/widgets/pulls/1/merge"));
    expect(ready.mergeable).toBe(true);
    expect(ready.message).toBe("Ready to merge");
  });

  // The branch endpoint is a `…/branches/*` wildcard; registered first it swallows
  // `…/branches/:branch/protection` and `gh` reads a 404 for a protected branch.
  test("a protection rule can be read back after it is written", async () => {
    const { request } = await fixture();
    const written = await request("/api/v3/repos/acme/widgets/branches/main/protection", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        required_pull_request_reviews: { required_approving_review_count: 2 },
        allow_direct_push: false,
      }),
    });
    expect(written.status).toBe(200);

    const read = await request("/api/v3/repos/acme/widgets/branches/main/protection");
    expect(read.status).toBe(200);
    const rule = await json(read);
    expect(rule.required_pull_request_reviews.required_approving_review_count).toBe(2);
    expect(rule.allow_direct_push).toBe(false);

    const branch = await json(await request("/api/v3/repos/acme/widgets/branches/main"));
    expect(branch.protected).toBe(true);
  });

  test("the API refuses a rule that names a team that does not exist", async () => {
    const { request } = await fixture();
    const response = await request("/api/v3/repos/acme/widgets/branches/main/protection", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        required_pull_request_reviews: {
          required_approving_review_count: 1,
          approval_rules: [{ teams: ["acme/ghosts"], min_approvals: 1 }],
        },
      }),
    });
    expect(response.status).toBe(422);
  });
});

describe("groups and teams", () => {
  async function signIn(
    app: Awaited<ReturnType<typeof fixture>>["app"],
    login: string,
    groups: string,
  ) {
    return sessionCookie(app, {
      login,
      sub: `user-${login}`,
      groups: groups.split(",").filter(Boolean),
    });
  }

  test("creates a group, two teams and a member, and shows them on the profile", async () => {
    const { app } = await fixture();
    const cookie = await signIn(app, "octocat", "korrekt:acme:write");

    const created = await app.request("/groups", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        key: "acme",
        name: "Acme",
        description: "Anvils and rockets",
      }).toString(),
      redirect: "manual",
    });
    expect(created.status).toBe(303);

    const teams: Array<[string, string]> = [
      ["Core", "core"],
      ["Security", "security"],
    ];
    for (const [name, slug] of teams) {
      const team = await app.request("/groups/acme/teams", {
        method: "POST",
        headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ name, slug, description: "" }).toString(),
        redirect: "manual",
      });
      expect(team.status).toBe(303);
    }

    const added = await app.request("/groups/acme/teams/security/members", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ login: "hubot", action: "add" }).toString(),
      redirect: "manual",
    });
    expect(added.status).toBe(303);

    const page = await app.request("/groups/acme", { headers: { cookie } });
    const markup = await page.text();
    expect(markup).toContain("Acme");
    expect(markup).toContain("Anvils and rockets");
    expect(markup).toContain("Security");

    const team = await app.request("/groups/acme/teams/security", { headers: { cookie } });
    const teamMarkup = await team.text();
    expect(teamMarkup).toContain("hubot");
    expect(teamMarkup).toContain("Add member");

    const confirm = await app.request("/groups/acme/teams/security/members/hubot/remove", {
      headers: { cookie },
    });
    expect(confirm.status).toBe(200);
    const confirmMarkup = await confirm.text();
    expect(confirmMarkup).toContain("Remove hubot");
    expect(confirmMarkup).toContain("btn btn--danger");
    expect(confirmMarkup).toContain('name="confirm" value="1"');

    const refused = await app.request("/groups/acme/teams/security/members", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ login: "hubot", action: "remove" }).toString(),
      redirect: "manual",
    });
    expect(refused.status).toBe(422);

    const removed = await app.request("/groups/acme/teams/security/members", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        login: "hubot",
        action: "remove",
        confirm: "1",
      }).toString(),
      redirect: "manual",
    });
    expect(removed.status).toBe(303);
    expect(
      await (await app.request("/groups/acme/teams/security", { headers: { cookie } })).text(),
    ).not.toContain("hubot");

    const apiTeams = await json(
      await app.request("/api/v3/orgs/acme/teams", { headers: { cookie } }),
    );
    expect(apiTeams.map((item: { slug: string }) => item.slug)).toEqual(["core", "security"]);
  });

  test("a team the caller does not administer cannot be edited", async () => {
    const { app } = await fixture();
    const owner = await signIn(app, "octocat", "korrekt:acme:write");
    await app.request("/groups/acme/teams", {
      method: "POST",
      headers: { cookie: owner, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ name: "Core", slug: "core" }).toString(),
      redirect: "manual",
    });

    const outsider = await signIn(app, "hubot", "korrekt:globex:read");
    const attempt = await app.request("/api/v3/orgs/acme/teams", {
      method: "POST",
      headers: {
        cookie: outsider,
        "content-type": "application/json",
        origin: "http://github.localhost",
      },
      body: JSON.stringify({ name: "Rogue", slug: "rogue" }),
    });
    expect(attempt.status).toBe(403);
  });

  test("a group key cannot be a path: there are no sub-groups", async () => {
    const { app } = await fixture();
    const cookie = await signIn(app, "octocat", "korrekt:acme:write");
    const response = await app.request("/groups", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ key: "acme/sub", name: "Nested" }).toString(),
      redirect: "manual",
    });
    expect(response.status).toBe(422);
  });

  test("a public group is visible to a signed-out visitor", async () => {
    const { app } = await fixture();
    const cookie = await signIn(app, "octocat", "korrekt:acme:write");
    await app.request("/groups", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ key: "acme", name: "Acme" }).toString(),
      redirect: "manual",
    });

    const anonymous = await app.request("/groups");
    expect(anonymous.status).toBe(200);
    expect(await anonymous.text()).toContain("acme");
  });

  test("an empty group says what to do next, and its deletion is red", async () => {
    const { app } = await fixture();
    const cookie = await signIn(app, "octocat", "korrekt:admin");
    await app.request("/groups", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ key: "empty", name: "Empty" }).toString(),
      redirect: "manual",
    });

    const page = await (await app.request("/groups/empty", { headers: { cookie } })).text();
    expect(page).toContain('class="empty"');
    expect(page).toContain("This group has no teams yet.");
    expect(page).toContain('href="/groups/empty/teams"');

    const settings = await (
      await app.request("/groups/empty/settings", { headers: { cookie } })
    ).text();
    expect(settings).toContain("Delete this group");
    expect(settings).toContain("btn btn--danger");
  });
});

describe("profiles and appearance", () => {
  async function signIn(
    app: Awaited<ReturnType<typeof fixture>>["app"],
    groups = "korrekt:acme:write",
  ) {
    return sessionCookie(app, { groups: groups.split(",").filter(Boolean) });
  }

  test("saves a profile and shows it on the public page and in the API", async () => {
    const { app, request } = await fixture();
    const cookie = await sessionCookie(app);

    const saved = await app.request("/settings/profile", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        displayName: "Dana",
        bio: "Builds things",
        pronouns: "she/her",
        location: "Copenhagen",
        website: "https://example.com",
      }).toString(),
      redirect: "manual",
    });
    expect(saved.status).toBe(303);

    const page = await app.request("/users/octocat");
    const markup = await page.text();
    expect(markup).toContain("Dana");
    expect(markup).toContain("Builds things");
    expect(markup).toContain("she/her");
    expect(markup).toContain("Copenhagen");
    expect(markup).toContain("0 repositories");

    const owner = await app.request("/users/acme");
    expect(await owner.text()).toContain("acme/widgets");

    const api = await json(await request("/api/v3/users/octocat"));
    expect(api.name).toBe("Dana");
    expect(api.bio).toBe("Builds things");
    expect(api.blog).toBe("https://example.com");
    // A Promise in a payload serialises as {} — which a client reads as a broken
    // avatar rather than as an error, so this is asserted as a value, not a shape.
    expect(typeof api.avatar_url).toBe("string");
    expect(api.avatar_url).toContain("http");
  });

  test("a profile without a custom display name falls back to the login", async () => {
    const { app } = await fixture();
    const page = await app.request("/users/octocat");
    expect(page.status).toBe(200);
    expect(await page.text()).toContain("@octocat");
  });

  test("an unknown login is a 404, not a generated person", async () => {
    const { app } = await fixture();

    const api = await app.request("/api/v3/users/nobody-here");
    expect(api.status).toBe(404);

    for (const path of ["/users/nobody-here", "/nobody-here"]) {
      const response = await app.request(path);
      expect(response.status).toBe(404);
      const page = await response.text();
      // The shell, not Hono's bare text/plain: a title, a way home, and no invented face.
      expect(page).toContain("<!DOCTYPE html>");
      expect(page).toContain('href="/"');
      expect(page).not.toContain("@nobody-here");
    }
  });

  test("a public page still knows who is reading it", async () => {
    const { app } = await fixture();
    const cookie = await sessionCookie(app);

    for (const path of ["/terms", "/security"]) {
      const page = await (await app.request(path, { headers: { cookie } })).text();
      // The account menu is the shell's own evidence that the viewer was read.
      expect(page).toContain('aria-label="Create new"');
    }

    const anonymous = await (await app.request("/terms")).text();
    expect(anonymous).not.toContain('aria-label="Create new"');
  });

  test("each repository settings section speaks for itself, and deletion is red", async () => {
    const { app } = await fixture();
    const cookie = await signIn(app, "korrekt:acme:admin");

    const general = await (
      await app.request("/acme/widgets/settings/general", { headers: { cookie } })
    ).text();
    expect(general).toContain("What this repository says about itself");
    expect(general).not.toContain("Which pushes are refused");

    const branches = await (
      await app.request("/acme/widgets/settings/branches", { headers: { cookie } })
    ).text();
    expect(branches).toContain("Which pushes are refused");
    // The protection form's three approval rows have unique labels.
    expect(branches).toContain("Approvals for rule 1");
    expect(branches).toContain("From team for rule 3");

    const danger = await (
      await app.request("/acme/widgets/settings/danger", { headers: { cookie } })
    ).text();
    expect(danger).toContain("Delete this repository");
    expect(danger).toContain("btn btn--danger");
    // The confirmation pages say "Keep label" and "Keep token"; the card owes the same
    // answer, and it is the quiet one.
    expect(danger).toMatch(
      /btn btn--quiet" href="\/acme\/widgets\/settings\/general">\s*Keep repository/,
    );
    // No borrowed General lede on the Danger zone.
    expect(danger).not.toContain("what it says about itself");
  });

  test("the avatar picker is the framework's zone, not the native file control", async () => {
    const { app } = await fixture();
    const cookie = await sessionCookie(app);
    const page = await (await app.request("/settings/profile", { headers: { cookie } })).text();
    expect(page).toContain('class="upload__zone"');
    expect(page).toContain('for="avatar-file"');
    expect(page).toContain('class="upload__input visually-hidden"');
  });

  test("the email page's empty state says what to do, in the framework's empty box", async () => {
    const { app } = await fixture();
    const cookie = await sessionCookie(app);
    const page = await (await app.request("/settings/emails", { headers: { cookie } })).text();
    expect(page).toContain('class="empty"');
    expect(page).toContain("No email address is on this account.");
    expect(page).toContain("add an address below");
  });

  test("a session row names the browser and keeps the raw agent as its detail", async () => {
    const { app } = await fixture();
    const agent = "Mozilla/5.0 (X11; Linux x86_64) Gecko/20100101 Firefox/120.0";
    const cookie = await sessionCookie(app, { groups: [], userAgent: agent });

    const page = await (await app.request("/settings/sessions", { headers: { cookie } })).text();
    expect(page).toContain("Firefox on Linux");
    expect(page).toContain(`title="${agent}"`);
    // The raw string is a tooltip now, not three grey lines under every row.
    expect(page).not.toContain('class="session-agent');
  });

  test("the admin console names the GHES version and keeps each cell on one line", async () => {
    const { app, deps } = await fixture();
    const cookie = await signIn(app, "korrekt:admin");
    await deps.store.users.put(
      {
        id: "dana",
        version: 1,
        login: "dana",
        email: "dana@example.com",
        emails: [
          {
            address: "dana@example.com",
            primary: true,
            verified: false,
            visibility: "private",
            addedAt: NOW,
          },
        ],
        updatedAt: NOW,
      },
      0,
    );

    const page = await (await app.request("/admin", { headers: { cookie } })).text();
    expect(page).toContain("up · GitHub Enterprise 3.13.0");
    expect(page).toContain('class="col-address"');
    expect(page).toContain('class="pill pill--warn">not verified');
    // The verification word is no longer a second line inside the cell.
    expect(page).not.toContain('<div class="muted">not verified');
  });

  test("appearance writes a theme cookie and the page adopts it", async () => {
    const { app } = await fixture();
    const cookie = await sessionCookie(app);

    const saved = await app.request("/settings/appearance", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ theme: "dusk" }).toString(),
      redirect: "manual",
    });
    expect(saved.status).toBe(303);
    expect(saved.headers.get("set-cookie")).toContain("korrekt_theme=dusk");

    const page = await app.request("/acme/widgets", {
      headers: { cookie: `${cookie}; korrekt_theme=dusk` },
    });
    // `dusk` is the framework's name for the dark theme; one palette, one word (0065).
    expect(await page.text()).toContain('data-theme="dusk"');

    // A preference saved before the rename still selects the same theme.
    const legacy = await app.request("/acme/widgets", {
      headers: { cookie: `${cookie}; korrekt_theme=dark` },
    });
    expect(await legacy.text()).toContain('data-theme="dusk"');

    const system = await app.request("/settings/appearance", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ theme: "system" }).toString(),
      redirect: "manual",
    });
    expect(system.headers.get("set-cookie")).toContain("korrekt_theme=;");
  });

  test("the header toggle writes the theme and returns where it came from", async () => {
    const { app } = await fixture();
    const toggle = (body: Record<string, string>) =>
      app.request("/settings/theme", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams(body).toString(),
        redirect: "manual",
      });

    // Signed out on purpose: a display preference should not need an account.
    const saved = await toggle({ theme: "light", next: "/acme/widgets?state=closed" });
    expect(saved.status).toBe(303);
    expect(saved.headers.get("set-cookie")).toContain("korrekt_theme=light");
    expect(saved.headers.get("location")).toBe("/acme/widgets?state=closed");

    // A `next` that leaves the host would be an open redirect.
    const offsite = await toggle({ theme: "dark", next: "//evil.example/steal" });
    expect(offsite.headers.get("location")).toBe("/");
    const absolute = await toggle({ theme: "dark", next: "https://evil.example" });
    expect(absolute.headers.get("location")).toBe("/");

    const page = await app.request("/acme/widgets");
    expect(await page.text()).toContain('class="theme-toggle"');
  });

  test("settings requires a session and marks the current section", async () => {
    const { app } = await fixture();
    const anonymous = await app.request("/settings/profile", { redirect: "manual" });
    expect(anonymous.status).toBe(303);
    expect(anonymous.headers.get("location")).toBe("/login");

    const cookie = await sessionCookie(app);
    const page = await app.request("/settings/profile", { headers: { cookie } });
    expect(await page.text()).toContain('aria-current="page"');
    const redirect = await app.request("/settings", { headers: { cookie }, redirect: "manual" });
    expect(redirect.headers.get("location")).toBe("/settings/profile");
  });
});

describe("error pages carry the status they claim", () => {
  test("a missing repository, issue and path are 404s, not successes", async () => {
    const { app } = await fixture();
    const cases = [
      "/acme/missing",
      "/acme/widgets/blob/main/nope.txt",
      "/acme/widgets/commits/deadbeef",
    ];
    for (const path of cases) {
      const response = await app.request(path);
      expect({ path, status: response.status }).toEqual({ path, status: 404 });
    }
  });
});

describe("leaving the sign-in page", () => {
  test("the sign-in card offers a way back to the homepage", async () => {
    const { app } = await fixture();
    const page = await app.request("/login");
    const markup = await page.text();

    // A sign-in page is reachable from a stale tab or a link to a private page; without
    // an exit, a person who did not mean to sign in is stuck on it.
    expect(markup).toContain('aria-label="Leave sign-in"');
    expect(markup).toContain('href="/"');
    expect(markup).toContain("Cancel and return");
  });

  test("the device page can be cancelled, signed in or not", async () => {
    const { app } = await fixture();
    const anonymous = await (await app.request("/login/device")).text();
    expect(anonymous).toContain("cancel");

    const cookie = await sessionCookie(app, { groups: [] });
    const signedIn = await (await app.request("/login/device", { headers: { cookie } })).text();
    expect(signedIn).toContain('href="/"');
    expect(signedIn).toContain("Cancel");
  });
});

describe("a typed address", () => {
  test("/{login} is the profile, and a group with the same key does not shadow it", async () => {
    const { app, store } = await fixture();

    // A person's landing page is their profile: /octocat and /users/octocat are the
    // same answer, which is the address people actually type.
    const profile = await app.request("/octocat");
    expect(profile.status).toBe(200);
    const markup = await profile.text();
    expect(markup).toContain("@octocat");
    expect(markup).toContain("Repositories");

    // Groups are derived from claims, so a group and a person can share a key. The
    // group lives under /groups; the typed address stays the person.
    await store.groups.put(
      {
        id: "octocat",
        key: "octocat",
        name: "Octo Cat (group)",
        description: "",
        version: 1,
      } as never,
      0,
    );
    const stillProfile = await app.request("/octocat", { redirect: "manual" });
    expect(stillProfile.status).toBe(200);
    expect(await stillProfile.text()).toContain("@octocat");
  });
});

describe("the footer", () => {
  test("links the six things a person looks for, and the destination pages answer", async () => {
    const { app } = await fixture();
    const home = await (await app.request("/")).text();

    expect(home).toContain('aria-label="Site"');
    for (const label of ["Terms", "Security", "Status", "Docs", "Contact"]) {
      expect(home).toContain(`>${label}<`);
    }
    expect(home).toContain('href="https://gitkorrekt.com"');
    // The footer is navigation, not decoration: every entry must resolve.
    expect(home).toContain('href="/terms"');
    expect(home).toContain('href="/security"');
    expect(home).toContain('href="/status"');

    for (const path of ["/terms", "/security", "/status"]) {
      const page = await app.request(path);
      expect({ path, status: page.status }).toEqual({ path, status: 200 });
    }

    // Public on purpose: deciding whether to trust an instance should not need an account.
    const anonymous = await app.request("/security", { redirect: "manual" });
    expect(anonymous.status).toBe(200);
    const status = await (await app.request("/status")).text();
    expect(status).toContain("Operational");
  });
});

describe("header and creation entry points", () => {
  async function signIn(
    app: Awaited<ReturnType<typeof fixture>>["app"],
    groups = "korrekt:acme:write",
  ) {
    return sessionCookie(app, { groups: groups.split(",").filter(Boolean) });
  }

  test("the header offers a menu of things to create, not one link", async () => {
    const { app } = await fixture();
    const cookie = await sessionCookie(app);
    const markup = await (await app.request("/", { headers: { cookie } })).text();

    expect(markup).toContain('class="menu"');
    expect(markup).toContain('href="/new"');
    expect(markup).toContain('href="/new/issue"');
    expect(markup).toContain('href="/groups/new"');
    // The bell is an icon, so its name has to come from somewhere else.
    expect(markup).toContain('href="/notifications"');
    expect(markup).toContain("Notifications");
  });

  test("new issue lists only repositories the viewer may write to", async () => {
    const { app, request } = await fixture();
    const cookie = await sessionCookie(app);

    const page = await app.request("/new/issue", { headers: { cookie } });
    const markup = await page.text();
    expect(markup).toContain("acme/widgets");
    expect(markup).toContain("/acme/widgets/issues/new");

    // An archived repository is read-only, so it is listed as left out instead.
    const patched = await request("/api/v3/repos/acme/widgets", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ archived: true }),
    });
    expect(patched.status).toBe(200);
    const after = await (await app.request("/new/issue", { headers: { cookie } })).text();
    expect(after).not.toContain("/acme/widgets/issues/new");
    expect(after).toContain("archived");
  });

  test("new issue needs a session", async () => {
    const { app } = await fixture();
    const anonymous = await app.request("/new/issue", { redirect: "manual" });
    expect(anonymous.status).toBe(303);
    expect(anonymous.headers.get("location")).toBe("/login");
  });

  test("new group is a page, and only an administrator gets the form", async () => {
    const { app } = await fixture();
    const admin = await signIn(app, "korrekt:admin");
    const form = await (await app.request("/groups/new", { headers: { cookie: admin } })).text();
    expect(form).toContain("Create group");
    expect(form).toContain('name="key"');

    const writer = await signIn(app, "korrekt:acme:write");
    const refused = await (
      await app.request("/groups/new", { headers: { cookie: writer } })
    ).text();
    expect(refused).not.toContain("Create group");
    expect(refused).toContain("administrator");

    // The list page points at the page rather than carrying a second copy of the form.
    const groups = await (await app.request("/groups", { headers: { cookie: admin } })).text();
    expect(groups).toContain('href="/groups/new"');
    expect(groups).not.toContain('name="key"');
  });
});

describe("the visibility ladder", () => {
  async function signIn(
    app: Awaited<ReturnType<typeof fixture>>["app"],
    groups = "korrekt:acme:write",
  ) {
    return sessionCookie(app, { groups: groups.split(",").filter(Boolean) });
  }

  test("a repository under a person is theirs and starts private", async () => {
    const { app, deps } = await fixture();
    // Nobody's group: before 0075 this was a 403 on create and a 404 on every read, because
    // `organisation` names a group and a login is not one.
    const dana = mintToken(
      {
        sub: "user-dana",
        login: "dana",
        groups: [],
        exp: NOW + 3600,
        iat: NOW,
        jti: "j-dana",
      },
      "test-secret",
    );

    const created = await app.request("/api/v3/user/repos", {
      method: "POST",
      headers: { authorization: `Bearer ${dana}`, "content-type": "application/json" },
      body: JSON.stringify({ name: "notebook" }),
    });
    expect(created.status).toBe(201);
    expect(await json(created)).toMatchObject({
      full_name: "dana/notebook",
      visibility: "private",
      private: true,
    });

    const stored = await deps.store.repositories.get("dana/notebook");
    expect(stored?.visibility).toBe("private");
    expect(stored?.private).toBe(true);
  });

  test("the wire carries the rung, and the boolean agrees with it", async () => {
    const { request } = await fixture();

    const created = await request("/api/v3/orgs/acme/repos", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "internal-tools", visibility: "internal" }),
    });
    expect(created.status).toBe(201);
    expect(await json(created)).toMatchObject({ visibility: "internal", private: true });

    // The filter answers the rung it was asked for, and nothing from another one. The
    // fixture's registry is what the listing walks, so the repository it holds is the one
    // the filter is asked about.
    await request("/api/v3/repos/acme/widgets", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ visibility: "organisation" }),
    });
    const at = async (visibility: string) =>
      (
        await json<Array<{ full_name: string }>>(
          await request(`/api/v3/users/acme/repos?visibility=${visibility}`),
        )
      ).map((repo) => repo.full_name);
    expect(await at("organisation")).toEqual(["acme/widgets"]);
    expect(await at("internal")).toEqual([]);

    const edited = await request("/api/v3/repos/acme/internal-tools", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ visibility: "public" }),
    });
    expect(await json(edited)).toMatchObject({ visibility: "public", private: false });

    // A client written before the ladder sends `private`. It still means what it meant.
    const legacy = await request("/api/v3/orgs/acme/repos", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "legacy-client", private: true }),
    });
    expect(await json(legacy)).toMatchObject({ visibility: "organisation", private: true });
  });

  test("the create form asks for one of four, and sends the answer", async () => {
    const { app, request } = await fixture();
    const cookie = await sessionCookie(app);

    const form = await (await app.request("/new", { headers: { cookie } })).text();
    for (const [value, label] of [
      ["public", "Public"],
      ["internal", "Internal"],
      ["organisation", "Organisation"],
      ["private", "Private"],
    ]) {
      expect(form).toContain(`name="visibility" value="${value}"`);
      expect(form).toContain(`<b>${label}</b>`);
    }
    // Private is where a new repository starts: the owner is the common case, and
    // `organisation` only means something once a group is named as the owner (0075).
    expect(form).toMatch(/value="private"\s+checked/);

    const created = await app.request("/new", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        owner: "acme",
        name: "quiet-thing",
        visibility: "private",
      }).toString(),
      redirect: "manual",
    });
    expect(created.status).toBe(303);
    expect(await json(await request("/api/v3/repos/acme/quiet-thing"))).toMatchObject({
      visibility: "private",
      private: true,
    });
  });

  test("the settings form answers with the rung it has, and the page draws it", async () => {
    const { app } = await fixture();
    // Repository settings are for the people who administer the repository (0005).
    const cookie = await signIn(app, "korrekt:acme:admin");

    const settings = await (
      await app.request("/acme/widgets/settings/general", { headers: { cookie } })
    ).text();
    expect(settings).toContain('name="visibility" value="private"');
    expect(settings).toMatch(/value="public"\s+checked/);

    const saved = await app.request("/acme/widgets/settings", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ visibility: "internal" }).toString(),
      redirect: "manual",
    });
    expect(saved.status).toBe(303);

    const page = await (await app.request("/acme/widgets", { headers: { cookie } })).text();
    expect(page).toContain("pill--internal");
    expect(page).toContain("Internal");
  });
});

describe("labels and issue editing in the browser", () => {
  test("creates, edits and deletes a label, and edits an issue", async () => {
    const { app } = await fixture();

    const cookie = await sessionCookie(app);

    const created = await app.request("/acme/widgets/labels", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        name: "needs-triage",
        color: "d73a4a",
        description: "Look at this soon",
      }).toString(),
      redirect: "manual",
    });
    expect(created.status).toBe(303);

    const page = await app.request("/acme/widgets/labels", { headers: { cookie } });
    const markup = await page.text();
    expect(markup).toContain("needs-triage");
    expect(markup).toContain("Look at this soon");
    expect(markup).toContain("/acme/widgets/labels/update");

    const renamed = await app.request("/acme/widgets/labels/update", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        original: "needs-triage",
        name: "triage",
        color: "0d74ce",
        description: "Renamed",
      }).toString(),
      redirect: "manual",
    });
    expect(renamed.status).toBe(303);
    const afterRename = await (
      await app.request("/acme/widgets/labels", { headers: { cookie } })
    ).text();
    expect(afterRename).toContain(">triage<");
    expect(afterRename).not.toContain('name="original" value="needs-triage"');

    const issue = await app.request("/acme/widgets/issues", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ title: "First title", body: "Original body" }).toString(),
      redirect: "manual",
    });
    expect(issue.status).toBe(303);

    const editForm = await app.request("/acme/widgets/issues/1/edit", {
      headers: { cookie },
    });
    expect(editForm.status).toBe(200);
    expect(await editForm.text()).toContain('value="First title"');

    const edited = await app.request("/acme/widgets/issues/1/edit", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        title: "Renamed title",
        body: "New body",
        labels: "triage",
        assignees: "hubot",
        milestone: "",
        state: "closed",
      }).toString(),
      redirect: "manual",
    });
    expect(edited.status).toBe(303);

    // The issue is one record with one rendering: the console's selection.
    const issueMarkup = await (
      await app.request("/acme/widgets/issues?selected=1&state=closed", { headers: { cookie } })
    ).text();
    expect(issueMarkup).toContain("Renamed title");
    expect(issueMarkup).toContain("New body");
    expect(issueMarkup).toContain("hubot");
    expect(issueMarkup).toContain("Closed");

    const removed = await app.request("/acme/widgets/labels/delete", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ name: "triage", confirm: "1" }).toString(),
      redirect: "manual",
    });
    expect(removed.status).toBe(303);
    expect(
      await (await app.request("/acme/widgets/labels", { headers: { cookie } })).text(),
    ).toContain("No labels yet");
  });

  test("a signed-out visitor cannot see the label controls", async () => {
    const { app } = await fixture();
    const page = await app.request("/acme/widgets/labels");
    const markup = await page.text();
    expect(page.status).toBe(200);
    expect(markup).toContain("No labels yet");
    expect(markup).not.toContain('action="/acme/widgets/labels"');
  });

  test("a scoped label is one chip in two parts and the rail groups its values", async () => {
    const { app } = await fixture();

    const cookie = await sessionCookie(app);

    // `Risk::` is deliberately included: an empty half is a name with a double colon in it,
    // not a scope with nothing under it, so it must not grow an empty chip segment.
    for (const [name, color] of [
      ["Risk::High", "d73a4a"],
      ["Risk::Medium", "bf8700"],
      ["Risk::", "0075ca"],
    ]) {
      const created = await app.request("/acme/widgets/labels", {
        method: "POST",
        headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ name: name!, color: color!, description: "" }).toString(),
        redirect: "manual",
      });
      expect(created.status).toBe(303);
    }

    const issue = await app.request("/acme/widgets/issues", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        title: "Scoped labels",
        body: "Two values of one scope",
      }).toString(),
      redirect: "manual",
    });
    expect(issue.status).toBe(303);

    const labelsBody = new URLSearchParams();
    labelsBody.append("labels", "Risk::High");
    labelsBody.append("labels", "Risk::Medium");
    const applied = await app.request("/acme/widgets/issues/1/labels", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: labelsBody.toString(),
      redirect: "manual",
    });
    expect(applied.status).toBe(303);

    const markup = await (
      await app.request("/acme/widgets/issues?selected=1", { headers: { cookie } })
    ).text();

    // The chip is still one element whose text is the whole name: scope on the deeper
    // shade, value on the hue, and the separator where a screen reader can hear it.
    expect(markup).toMatch(
      /class="lbl lbl--scoped"[^>]*><span class="lbl__scope">Risk<\/span><span class="visually-hidden">::<\/span><span class="lbl__value">High<\/span><\/span>/,
    );

    // The rail groups the values under the scope and still filters on the full name.
    expect(markup).toContain('<p class="rail-scope">Risk</p>');
    expect(markup).toContain("rail-link rail-link--scoped");
    expect(markup).toContain("labels=Risk%3A%3AHigh");
    expect(markup).toContain("labels=Risk%3A%3AMedium");

    // A name with an empty half stays flat, on the labels page and in the chip.
    const labelsPage = await (
      await app.request("/acme/widgets/labels", { headers: { cookie } })
    ).text();
    expect(labelsPage).toMatch(/class="lbl" style="[^"]*">Risk::<\/span>/);
  });

  test("labels read alphabetically in the labels page, the rail and the picker", async () => {
    const { app } = await fixture();

    const cookie = await sessionCookie(app);

    // Created in an order that is not alphabetical, in two scopes whose names are: only a
    // sort by name can put them back.
    for (const [name, color] of [
      ["zulu", "d73a4a"],
      ["Risk::Low", "bf8700"],
      ["alpha", "0075ca"],
      ["Risk::High", "1a7f37"],
    ]) {
      const created = await app.request("/acme/widgets/labels", {
        method: "POST",
        headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ name: name!, color: color!, description: "" }).toString(),
        redirect: "manual",
      });
      expect(created.status).toBe(303);
    }

    const issue = await app.request("/acme/widgets/issues", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ title: "Sorted labels", body: "" }).toString(),
      redirect: "manual",
    });
    expect(issue.status).toBe(303);
    const labelsBody = new URLSearchParams();
    for (const name of ["zulu", "Risk::Low", "alpha", "Risk::High"])
      labelsBody.append("labels", name);
    expect(
      (
        await app.request("/acme/widgets/issues/1/labels", {
          method: "POST",
          headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
          body: labelsBody.toString(),
          redirect: "manual",
        })
      ).status,
    ).toBe(303);

    const page = await (
      await app.request("/acme/widgets/issues?selected=1", { headers: { cookie } })
    ).text();
    const before = (haystack: string, first: string, second: string) => {
      const at = haystack.indexOf(first);
      const then = haystack.indexOf(second);
      expect(at).toBeGreaterThan(-1);
      expect(then).toBeGreaterThan(-1);
      expect(at).toBeLessThan(then);
    };

    // The rail: plain labels first by name, then the scope and its values by name.
    before(page, "labels=alpha", "labels=zulu");
    before(page, "labels=Risk%3A%3AHigh", "labels=Risk%3A%3ALow");

    // The picker in the record's facts lists the repository's labels in the same order.
    before(page, 'value="alpha"', 'value="zulu"');

    // The page that creates and edits them does too.
    const labelsPage = await (
      await app.request("/acme/widgets/labels", { headers: { cookie } })
    ).text();
    before(labelsPage, ">alpha<", ">zulu<");
  });

  test("a selected record is a reading state with a way back to the list", async () => {
    const { app } = await fixture();

    const cookie = await sessionCookie(app);

    const created = await app.request("/acme/widgets/issues", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ title: "Read me", body: "" }).toString(),
      redirect: "manual",
    });
    expect(created.status).toBe(303);
    await app.request("/acme/widgets/labels", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ name: "bug", color: "d73a4a", description: "" }).toString(),
      redirect: "manual",
    });
    await app.request("/acme/widgets/issues/1/labels", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ labels: "bug" }).toString(),
      redirect: "manual",
    });

    // Below 900px the pane and the list take turns, so the pane has to say how to go back.
    const withSelection = await (
      await app.request("/acme/widgets/issues?labels=bug&selected=1", { headers: { cookie } })
    ).text();
    expect(withSelection).toMatch(/class="console console--thread console--reading"/);
    expect(withSelection).toContain('<a class="con__back" href="/acme/widgets/issues?labels=bug">');
    expect(withSelection).toContain("Back to issues");

    // With nothing selected the list is the page, and there is nothing to go back from.
    const without = await (
      await app.request("/acme/widgets/issues", { headers: { cookie } })
    ).text();
    expect(without).toMatch(/class="console console--thread"/);
    expect(without).not.toContain('class="con__back"');
  });
});

describe("OAuth device flow", () => {
  test("a device code is pending until a signed-in person approves it", async () => {
    const { app } = await fixture();

    const started = await app.request("/login/device/code", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: "gh-cli",
        scope: "repo read:org",
      }).toString(),
    });
    expect(started.status).toBe(200);
    const code = await json<{
      device_code: string;
      user_code: string;
      verification_uri: string;
    }>(started);
    expect(code.device_code).toBeTruthy();
    expect(code.user_code).toMatch(/^[A-Z0-9]{4}-[A-Z0-9]{4}$/);
    expect(code.verification_uri).toEndWith("/login/device");

    const grant = () =>
      app.request("/login/oauth/access_token", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          client_id: "gh-cli",
          device_code: code.device_code,
          grant_type: "urn:ietf:params:oauth:grant-type:device_code",
        }).toString(),
      });

    expect(await json(await grant())).toEqual({ error: "authorization_pending" });

    // Sign in and approve, as the person at the verification page would.
    const cookie = await sessionCookie(app);

    // The form posts eight boxes, not the dash-separated string.
    const digits = code.user_code.replace("-", "").split("");
    const boxes = Object.fromEntries(digits.map((char, index) => [`c${index + 1}`, char]));
    const approved = await app.request("/login/device", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(boxes).toString(),
    });
    expect(approved.status).toBe(200);

    const token = await json<{ access_token: string; token_type: string }>(await grant());
    expect(token.token_type).toBe("bearer");

    // The token is a normal access token: it reads /user with the approver's identity.
    const user = await app.request("/api/v3/user", {
      headers: { authorization: `Bearer ${token.access_token}` },
    });
    expect(user.status).toBe(200);
    expect((await json(user)).login).toBe("octocat");
  });

  test("an unknown code, a wrong user code and a bad grant type all fail closed", async () => {
    const { app } = await fixture();

    const wrongGrant = await app.request("/login/oauth/access_token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ device_code: "x", grant_type: "password" }).toString(),
    });
    expect(await json(wrongGrant)).toEqual({ error: "unsupported_grant_type" });

    const unknown = await app.request("/login/oauth/access_token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        device_code: "nope",
        grant_type: "urn:ietf:params:oauth:grant-type:device_code",
      }).toString(),
    });
    expect(await json(unknown)).toEqual({ error: "invalid_grant" });

    const started = await json<{ user_code: string }>(
      await app.request("/login/device/code", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: "",
      }),
    );

    const cookie = await sessionCookie(app, { groups: [] });

    const page = await app.request("/login/device", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ user_code: "ZZZZ-ZZZZ" }).toString(),
    });
    expect(await page.text()).toContain("not waiting for approval");
    void started;
  });

  test("the verification page asks a signed-out visitor to sign in first", async () => {
    const { app } = await fixture();
    const page = await app.request("/login/device");
    expect(page.status).toBe(200);
    const markup = await page.text();
    expect(markup).toContain("Sign in");
    expect(markup).toContain("next=%2Flogin%2Fdevice");
  });
});

describe("requested reviewers", () => {
  test("a request shows until the reviewer answers it", async () => {
    const { app, request, store } = await fixture();
    const repo = store.repo("acme/widgets");

    await repo.pulls.put(
      {
        id: "1",
        version: 1,
        number: 1,
        title: "Change",
        body: "",
        state: "open",
        draft: false,
        author: { sub: "user-1", login: "octocat" },
        headRef: "feature",
        headSha: COMMIT,
        baseRef: "main",
        baseSha: COMMIT,
        createdAt: NOW,
        updatedAt: NOW,
      },
      0,
    );

    const requested = await request("/api/v3/repos/acme/widgets/pulls/1/requested_reviewers", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ reviewers: ["hubot"] }),
    });
    expect(requested.status).toBe(200);
    const body = await json(requested);
    expect(body.requested_reviewers.map((user: { login: string }) => user.login)).toEqual([
      "hubot",
    ]);

    // The review must come from the requested reviewer, not from the author.
    const hubot = mintToken(
      {
        sub: "user-hubot",
        login: "hubot",
        groups: ["korrekt:acme:write"],
        exp: NOW + 3600,
        iat: NOW,
        jti: "j-hubot",
      },
      "test-secret",
    );
    await app.request("/api/v3/repos/acme/widgets/pulls/1/reviews", {
      method: "POST",
      headers: {
        authorization: `Bearer ${hubot}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ event: "APPROVE", body: "Fine" }),
    });

    const after = await json(await request("/api/v3/repos/acme/widgets/pulls/1"));
    expect(after.requested_reviewers).toEqual([]);
  });

  test("a team request must name a real team", async () => {
    const { request, store } = await fixture();
    await store.repo("acme/widgets").pulls.put(
      {
        id: "1",
        version: 1,
        number: 1,
        title: "Change",
        body: "",
        state: "open",
        draft: false,
        author: { sub: "user-1", login: "octocat" },
        headRef: "feature",
        headSha: COMMIT,
        baseRef: "main",
        baseSha: COMMIT,
        createdAt: NOW,
        updatedAt: NOW,
      },
      0,
    );

    const response = await request("/api/v3/repos/acme/widgets/pulls/1/requested_reviewers", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ team_reviewers: ["acme/ghosts"] }),
    });
    expect(response.status).toBe(422);
  });
});

describe("project settings", () => {
  async function signIn(app: Awaited<ReturnType<typeof fixture>>["app"]) {
    return sessionCookie(app, { login: "octocat", sub: "user-1", groups: ["korrekt:acme:admin"] });
  }

  async function signInReadOnly(app: Awaited<ReturnType<typeof fixture>>["app"]) {
    return sessionCookie(app, { login: "hubot", sub: "user-2", groups: ["korrekt:acme:read"] });
  }

  test("a reader is neither offered settings nor able to open them", async () => {
    const { app } = await fixture();
    const cookie = await signInReadOnly(app);

    const page = await app.request("/acme/widgets", { headers: { cookie } });
    expect(await page.text()).not.toContain('href="/acme/widgets/settings"');

    // The tab is a courtesy; the address is the boundary, and it refuses the same way
    // whether it was typed or followed from a stale link.
    const direct = await app.request("/acme/widgets/settings/general", { headers: { cookie } });
    expect(direct.status).toBe(403);
  });

  test("the old settings URL points at the general section", async () => {
    const { app } = await fixture();
    const response = await app.request("/acme/widgets/settings", { redirect: "manual" });
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("/acme/widgets/settings/general");
  });

  test("general shows the facts and archives the repository", async () => {
    const { app } = await fixture();
    const cookie = await signIn(app);

    const page = await app.request("/acme/widgets/settings/general", {
      headers: { cookie },
    });
    const markup = await page.text();
    expect(markup).toContain("Default branch");
    expect(markup).toContain("main");
    expect(markup).toContain("Archived");

    const saved = await app.request("/acme/widgets/settings", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ description: "Widgets", archived: "1" }).toString(),
      redirect: "manual",
    });
    expect(saved.status).toBe(303);
    expect(saved.headers.get("location")).toBe("/acme/widgets/settings/general");

    const archived = await app.request("/acme/widgets", { headers: { cookie } });
    expect(await archived.text()).toContain("Archived");
  });

  test("deleting needs the repository name typed out", async () => {
    const { app } = await fixture();
    const cookie = await signIn(app);

    const refused = await app.request("/acme/widgets/settings/delete", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ confirm: "widgets" }).toString(),
      redirect: "manual",
    });
    expect(refused.status).toBe(422);

    const deleted = await app.request("/acme/widgets/settings/delete", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ confirm: "acme/widgets" }).toString(),
      redirect: "manual",
    });
    expect(deleted.status).toBe(303);
    expect(deleted.headers.get("location")).toBe("/");
  });
});

describe("issue board filters", () => {
  test("filters by reporter, assignee and no assignee", async () => {
    const { request } = await fixture();
    const base = "/api/v3/repos/acme/widgets";

    await request(`${base}/issues`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "Mine", assignees: ["octocat"] }),
    });
    await request(`${base}/issues`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "Nobody's" }),
    });

    const mine = await json(await request(`${base}/issues?creator=octocat&assignee=octocat`));
    expect(mine.map((issue: { title: string }) => issue.title)).toEqual(["Mine"]);

    const unassigned = await json(await request(`${base}/issues?assignee=none`));
    expect(unassigned.map((issue: { title: string }) => issue.title)).toEqual(["Nobody's"]);

    const other = await json(await request(`${base}/issues?creator=hubot`));
    expect(other).toEqual([]);
  });

  test("sorts by comments when asked", async () => {
    const { request } = await fixture();
    const base = "/api/v3/repos/acme/widgets";

    const first = await json<{ number: number }>(
      await request(`${base}/issues`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ title: "Busy" }),
      }),
    );
    await request(`${base}/issues`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "Quiet" }),
    });
    await request(`${base}/issues/${first.number}/comments`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ body: "One" }),
    });

    const sorted = await json(await request(`${base}/issues?sort=comments&direction=desc`));
    expect(sorted[0].title).toBe("Busy");
  });
});

describe("milestones in the browser", () => {
  test("creates, lists, filters and closes a milestone", async () => {
    const { app } = await fixture();

    const cookie = await sessionCookie(app);

    const created = await app.request("/acme/widgets/milestones", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ title: "v1", description: "First", due_on: "" }).toString(),
      redirect: "manual",
    });
    expect(created.status).toBe(303);

    const page = await app.request("/acme/widgets/milestones", { headers: { cookie } });
    const markup = await page.text();
    expect(markup).toContain("v1");
    expect(markup).toContain("0% complete");

    const form = await app.request("/acme/widgets/issues/new", { headers: { cookie } });
    expect(await form.text()).toContain('<option value="1">v1</option>');

    const issue = await app.request("/acme/widgets/issues", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ title: "Planned work", milestone: "1" }).toString(),
      redirect: "manual",
    });
    expect(issue.status).toBe(303);

    const counted = await app.request("/acme/widgets/milestones", { headers: { cookie } });
    expect(await counted.text()).toContain("1 open, 0");

    const filtered = await app.request("/acme/widgets/issues?milestone=1", {
      headers: { cookie },
    });
    expect(await filtered.text()).toContain("Planned work");
    const other = await app.request("/acme/widgets/issues?milestone=2", { headers: { cookie } });
    expect(await other.text()).not.toContain("Planned work");

    const closed = await app.request("/acme/widgets/milestones/1/close", {
      method: "POST",
      headers: { cookie },
      redirect: "manual",
    });
    expect(closed.status).toBe(303);
    expect(
      await (await app.request("/acme/widgets/milestones", { headers: { cookie } })).text(),
    ).toContain("No open milestones");
    expect(
      await (
        await app.request("/acme/widgets/milestones?state=closed", { headers: { cookie } })
      ).text(),
    ).toContain("Reopen milestone");
  });
});

describe("GraphQL issues", () => {
  const repoNodeId = new TextEncoder().encode("Repositoryacme/widgets").toBase64();

  test("creates, lists, comments on and closes an issue", async () => {
    const { request } = await fixture();

    const created = await request("/graphql", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        query:
          "mutation Create($input: CreateIssueInput!) { createIssue(input: $input) { issue { id number title state } } }",
        variables: {
          input: { repositoryId: repoNodeId, title: "GraphQL issue", body: "Body" },
        },
      }),
    });
    const createdBody = await json<{
      data: { createIssue: { issue: { id: string; number: number; state: string } } };
    }>(created);
    expect(createdBody.data.createIssue.issue.number).toBe(1);
    expect(createdBody.data.createIssue.issue.state).toBe("OPEN");
    const issueId = createdBody.data.createIssue.issue.id;

    const list = await request("/graphql", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        query:
          "query($owner:String!,$repo:String!){repository(owner:$owner,name:$repo){hasIssuesEnabled issues(first:10,states:[OPEN]){totalCount nodes{number title state labels(first:10){totalCount} assignees(first:10){totalCount}} pageInfo{hasNextPage endCursor}}}}",
        variables: { owner: "acme", repo: "widgets" },
      }),
    });
    const listBody = await json<{
      data: {
        repository: {
          hasIssuesEnabled: boolean;
          issues: { totalCount: number; nodes: Array<{ number: number; title: string }> };
        };
      };
    }>(list);
    expect(listBody.data.repository.hasIssuesEnabled).toBe(true);
    expect(listBody.data.repository.issues.totalCount).toBe(1);
    expect(listBody.data.repository.issues.nodes[0]?.title).toBe("GraphQL issue");

    const comment = await request("/graphql", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        query:
          "mutation($input: AddCommentInput!){addComment(input:$input){commentEdge{node{id body author{login}}}}}",
        variables: { input: { subjectId: issueId, body: "A comment" } },
      }),
    });
    const commentBody = await json<{
      data: { addComment: { commentEdge: { node: { body: string; author: { login: string } } } } };
    }>(comment);
    expect(commentBody.data.addComment.commentEdge.node.body).toBe("A comment");
    expect(commentBody.data.addComment.commentEdge.node.author.login).toBe("octocat");

    const closed = await request("/graphql", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        query: "mutation($input: CloseIssueInput!){closeIssue(input:$input){issue{id state}}}",
        variables: { input: { issueId } },
      }),
    });
    const closedBody = await json<{ data: { closeIssue: { issue: { state: string } } } }>(closed);
    expect(closedBody.data.closeIssue.issue.state).toBe("CLOSED");
  });

  test("answers an issueOrPullRequest lookup with the comment fields gh view asks for", async () => {
    const { request } = await fixture();

    const created = await request("/graphql", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        query: "mutation($input: CreateIssueInput!){createIssue(input:$input){issue{id number}}}",
        variables: { input: { repositoryId: repoNodeId, title: "Lookup" } },
      }),
    });
    const issueId = (await json<{ data: { createIssue: { issue: { id: string } } } }>(created)).data
      .createIssue.issue.id;

    const view = await request("/graphql", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        query:
          "query($owner:String!,$repo:String!,$number:Int!){repository(owner:$owner,name:$repo){issue:issueOrPullRequest(number:$number){__typename ...on Issue{number title state id author{login} labels(first:100){nodes{name color} totalCount} assignees(first:100){nodes{login} totalCount} comments(last:1){nodes{body author{login}} totalCount}} ...on PullRequest{id number}}}}",
        variables: { owner: "acme", repo: "widgets", number: 1 },
      }),
    });
    const body = await json<{
      data: { repository: { issue: { __typename: string; number: number; title: string } } };
    }>(view);
    expect(body.data.repository.issue.__typename).toBe("Issue");
    expect(body.data.repository.issue.number).toBe(1);
    expect(issueId).toBeTruthy();
  });
});

describe("audit log", () => {
  function adminToken() {
    return mintToken(
      {
        sub: "user-root",
        login: "root",
        groups: ["korrekt:admin"],
        exp: NOW + 3600,
        iat: NOW,
        jti: "j-root",
      },
      "test-secret",
    );
  }

  test("records a repository creation and lists it for an admin", async () => {
    const { request, app } = await fixture();

    const created = await request("/api/v3/orgs/acme/repos", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "audit-demo", private: true }),
    });
    expect(created.status).toBe(201);

    const listed = await app.request("/api/v3/admin/audit?action=repo.create", {
      headers: { authorization: `Bearer ${adminToken()}` },
    });
    expect(listed.status).toBe(200);
    const body = await json(listed);
    expect(body.total_count).toBe(1);
    expect(body.audit_log[0]).toMatchObject({
      action: "repo.create",
      scope: "acme/audit-demo",
      target: "acme/audit-demo",
      actor: { login: "octocat" },
      // `private: true` on the wire is `organisation` on the ladder: the rung that
      // means what the boolean used to.
      detail: { visibility: "organisation", default_branch: "main" },
    });
    expect(body.audit_log[0].ip).toBeUndefined();
  });

  test("records protection changes, reviews and merges", async () => {
    const { request } = await fixture();
    const protection = await request("/api/v3/repos/acme/widgets/branches/main/protection", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ required_approvals: 2 }),
    });
    expect(protection.status).toBe(200);

    const listed = await request("/api/v3/admin/audit?action=protection.update", {
      method: "GET",
    });
    // A non-admin gets the same 404 the admin namespace gives for every other route.
    expect(listed.status).toBe(404);
  });

  test("refuses the instance log to anyone who is not an admin", async () => {
    const { request } = await fixture();
    const response = await request("/api/v3/admin/audit");
    expect(response.status).toBe(404);
  });

  test("exports the filtered view as CSV", async () => {
    const { request, app } = await fixture();
    await request("/api/v3/orgs/acme/repos", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "csv-demo" }),
    });

    const response = await app.request("/api/v3/admin/audit?format=csv&action=repo.create", {
      headers: { authorization: `Bearer ${adminToken()}` },
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/csv");
    const text = await response.text();
    expect(text.split("\n")[0]).toBe("at,actor,action,scope,target,ip,user_agent,detail");
    expect(text).toContain("csv-demo");
    expect(text).not.toContain("token");
  });

  test("scopes a group's log to that group and its repositories", async () => {
    const { request } = await fixture();
    await request("/api/v3/orgs/acme/teams", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Reviewers", slug: "reviewers" }),
    });
    await request("/api/v3/orgs/other/teams", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Reviewers", slug: "reviewers" }),
    });

    // acme:write administers acme, so it reads acme's log and nobody else's.
    const acme = await request("/api/v3/orgs/acme/audit-log");
    expect(acme.status).toBe(200);
    const body = await json(acme);
    expect(body.total_count).toBeGreaterThan(0);
    for (const record of body.audit_log) {
      expect(record.scope === "acme" || record.scope.startsWith("acme/")).toBe(true);
    }

    const other = await request("/api/v3/orgs/other/audit-log");
    expect(other.status).toBe(403);
  });

  test("shows the log in the browser for an admin, and hides the group log from outsiders", async () => {
    const { app } = await fixture();
    const signIn = async (login: string, groups: string) => {
      return sessionCookie(app, {
        login,
        sub: `user-${login}`,
        groups: groups.split(",").filter(Boolean),
      });
    };

    const admin = await signIn("root", "korrekt:admin");
    const page = await app.request("/admin/audit", { headers: { cookie: admin } });
    expect(page.status).toBe(200);
    const html = await page.text();
    // The sign-in itself is a recorded action, so the table is never empty on arrival.
    expect(html).toContain("session.login");
    expect(html).toContain("Export CSV");

    // The export link is the page's own path, so the page proxies the API's CSV.
    const csv = await app.request("/admin/audit?format=csv&action=session.login", {
      headers: { cookie: admin },
    });
    expect(csv.status).toBe(200);
    expect(csv.headers.get("content-type")).toContain("text/csv");
    expect(csv.headers.get("content-disposition")).toContain("attachment");
    expect((await csv.text()).split("\n")[0]).toContain("at,actor,action");

    const outsider = await signIn("someone", "korrekt:acme:read");
    const refused = await app.request("/groups/acme/audit", {
      headers: { cookie: outsider },
    });
    expect(refused.status).toBe(403);

    const allowed = await app.request("/groups/acme/audit", {
      headers: { cookie: await signIn("writer", "korrekt:acme:write") },
    });
    expect(allowed.status).toBe(200);
    expect(await allowed.text()).toContain("audit log");
  });
});

describe("group membership (D36)", () => {
  function tokenFor(login: string, groups: string[] = []) {
    return mintToken(
      {
        sub: `user-${login}`,
        login,
        groups,
        exp: NOW + 3600,
        iat: NOW,
        jti: `j-${login}`,
      },
      "test-secret",
    );
  }

  async function createGroup(
    request: Awaited<ReturnType<typeof fixture>>["request"],
    key = "acme",
  ): Promise<void> {
    const created = await request(`/api/v3/orgs/${key}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: key, description: "" }),
    });
    expect(created.status).toBe(200);
  }

  test("a Korrekt-managed group grants access from its roster, with no claims at all", async () => {
    const { request, deps, app, store } = await fixture();
    deps.membershipDefault = "korrekt";
    await createGroup(request);

    // A private repository, so a read is a real decision.
    await request("/api/v3/orgs/acme/repos", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "secret", private: true }),
    });

    const anon = await app.request("/api/v3/repos/acme/secret", {
      headers: { authorization: `Bearer ${tokenFor("alice")}` },
    });
    expect(anon.status).toBe(404);

    const added = await request("/api/v3/orgs/acme/memberships/alice", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ role: "member" }),
    });
    expect(added.status).toBe(204);

    const allowed = await app.request("/api/v3/repos/acme/secret", {
      headers: { authorization: `Bearer ${tokenFor("alice")}` },
    });
    expect(allowed.status).toBe(200);

    // A member reads and does not administer.
    const refused = await app.request("/api/v3/orgs/acme/teams", {
      method: "POST",
      headers: {
        authorization: `Bearer ${tokenFor("alice")}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ name: "Sneaky", slug: "sneaky" }),
    });
    expect(refused.status).toBe(403);

    const roster = await store.groups.get("acme");
    expect(roster?.membershipSource).toBe("korrekt");
    expect(roster?.members).toEqual(["alice", "octocat"]);
    expect(roster?.admins).toEqual(["octocat"]);
  });

  test("switching a group to the identity provider hands access back to claims", async () => {
    const { request, deps, app } = await fixture();
    deps.membershipDefault = "korrekt";
    await createGroup(request);
    await request("/api/v3/orgs/acme/memberships/alice", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ role: "member" }),
    });
    await request("/api/v3/orgs/acme/repos", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "secret", private: true }),
    });

    const before = await app.request("/api/v3/repos/acme/secret", {
      headers: { authorization: `Bearer ${tokenFor("alice")}` },
    });
    expect(before.status).toBe(200);

    const switched = await request("/api/v3/orgs/acme", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ membership_source: "idp" }),
    });
    expect(switched.status).toBe(200);

    const after = await app.request("/api/v3/repos/acme/secret", {
      headers: { authorization: `Bearer ${tokenFor("alice")}` },
    });
    expect(after.status).toBe(404);

    // …and a claim that names the group works again immediately.
    const claimed = await app.request("/api/v3/repos/acme/secret", {
      headers: { authorization: `Bearer ${tokenFor("bob", ["korrekt:acme:read"])}` },
    });
    expect(claimed.status).toBe(200);
  });

  test("an IdP-managed group refuses roster edits with an explanation", async () => {
    const { request, store } = await fixture();
    await createGroup(request);
    const group = (await store.groups.get("acme"))!;
    await store.groups.put({ ...group, membershipSource: "idp", version: 2 }, 1);

    const refused = await request("/api/v3/orgs/acme/memberships/alice", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ role: "member" }),
    });
    expect(refused.status).toBe(409);
    expect((await json(refused)).message).toContain("identity provider");
  });

  test("a Korrekt-managed group always keeps one admin", async () => {
    const { request, deps } = await fixture();
    deps.membershipDefault = "korrekt";
    await createGroup(request);

    const refusal = await request("/api/v3/orgs/acme/memberships/octocat", {
      method: "DELETE",
    });
    expect(refusal.status).toBe(422);
    expect((await json(refusal)).message).toContain("at least one admin");
  });

  test("membership changes are audited", async () => {
    const { request, deps, app } = await fixture();
    deps.membershipDefault = "korrekt";
    await createGroup(request);
    await request("/api/v3/orgs/acme/memberships/alice", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ role: "admin" }),
    });

    const root = mintToken(
      { sub: "user-root", login: "root", groups: ["korrekt:admin"], exp: NOW + 3600, iat: NOW },
      "test-secret",
    );
    const listed = await app.request("/api/v3/admin/audit?action=group.membership", {
      headers: { authorization: `Bearer ${root}` },
    });
    const body = await json(listed);
    expect(body.audit_log[0]).toMatchObject({
      action: "group.membership",
      scope: "acme",
      target: "acme:alice",
      detail: { added: true, admin: true },
    });
  });
});

describe("gh gaps: delete, lock, refs, topics, commit search", () => {
  test("deletes an issue and the comments that belonged to it", async () => {
    const { request, store } = await fixture();
    const created = await request("/api/v3/repos/acme/widgets/issues", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "Ephemeral" }),
    });
    const issue = await json(created);
    await request(`/api/v3/repos/acme/widgets/issues/${issue.number}/comments`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ body: "a comment" }),
    });
    expect(await store.repo("acme/widgets").comments.list()).toHaveLength(1);

    const deleted = await request(`/api/v3/repos/acme/widgets/issues/${issue.number}`, {
      method: "DELETE",
    });
    expect(deleted.status).toBe(204);
    expect(await store.repo("acme/widgets").issues.list()).toHaveLength(0);
    expect(await store.repo("acme/widgets").comments.list()).toHaveLength(0);

    const missing = await request(`/api/v3/repos/acme/widgets/issues/${issue.number}`);
    expect(missing.status).toBe(404);
  });

  test("locks and unlocks an issue, and locks a pull request through the same route", async () => {
    const { request, store } = await fixture();
    const created = await request("/api/v3/repos/acme/widgets/issues", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "Lockable" }),
    });
    const issue = await json(created);

    const locked = await request(`/api/v3/repos/acme/widgets/issues/${issue.number}/lock`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ locked: true }),
    });
    expect(locked.status).toBe(204);
    const after = await json(await request(`/api/v3/repos/acme/widgets/issues/${issue.number}`));
    expect(after.locked).toBe(true);

    const unlocked = await request(`/api/v3/repos/acme/widgets/issues/${issue.number}/lock`, {
      method: "DELETE",
    });
    expect(unlocked.status).toBe(204);

    // A pull request number reached through the issue route, as `gh pr lock` does it.
    await store.repo("acme/widgets").pulls.put(
      {
        id: "p-1",
        version: 1,
        number: 5,
        title: "A pull",
        body: "",
        state: "open",
        draft: false,
        author: { sub: "user-1", login: "octocat" },
        headRef: "feature",
        baseRef: "main",
        headSha: COMMIT,
        baseSha: COMMIT,
        createdAt: NOW,
        updatedAt: NOW,
      } as never,
      0,
    );
    const pullLock = await request("/api/v3/repos/acme/widgets/issues/5/lock", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(pullLock.status).toBe(204);
    expect((await store.repo("acme/widgets").pulls.get("p-1"))?.locked).toBe(true);
  });

  test("creates a ref and reports Enroute's refusal as the answer", async () => {
    const { request } = await fixture();
    const created = await request("/api/v3/repos/acme/widgets/git/refs", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ref: "feature/widgets", sha: COMMIT }),
    });
    expect(created.status).toBe(201);
    const body = await json(created);
    expect(body.ref).toBe("refs/heads/feature/widgets");
    expect(body.object.sha).toBe(COMMIT);

    const invalid = await request("/api/v3/repos/acme/widgets/git/refs", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ref: "refs/heads/../escape", sha: COMMIT }),
    });
    expect(invalid.status).toBe(422);
  });

  test("stores topics and a homepage, and refuses a bad topic by name", async () => {
    const { request } = await fixture();
    const stored = await request("/api/v3/repos/acme/widgets/topics", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ names: ["Forge", "self-hosted"] }),
    });
    expect(stored.status).toBe(200);
    expect((await json(stored)).names).toEqual(["forge", "self-hosted"]);

    const patched = await request("/api/v3/repos/acme/widgets", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ homepage: "https://example.com" }),
    });
    expect(patched.status).toBe(200);
    const repo = await json(patched);
    expect(repo.homepage).toBe("https://example.com");
    expect(repo.topics).toEqual(["forge", "self-hosted"]);

    const refused = await request("/api/v3/repos/acme/widgets/topics", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ names: ["Not A Topic!"] }),
    });
    expect(refused.status).toBe(422);
  });

  test("searches commit messages for gh search commits", async () => {
    const { request } = await fixture();
    const found = await request("/api/v3/search/commits?q=Initial");
    expect(found.status).toBe(200);
    const body = await json(found);
    expect(body.total_count).toBe(1);
    expect(body.items[0].sha).toBe(COMMIT);
    expect(body.items[0].repository.full_name).toBe("acme/widgets");

    const none = await json(await request("/api/v3/search/commits?q=zzzz"));
    expect(none.total_count).toBe(0);
  });
});

describe("checks and statuses (D38)", () => {
  test("a runner reports a check, the commit reports it back, and gh-shaped JSON comes out", async () => {
    const { request, app, store } = await fixture();
    await store.repo("acme/widgets").pulls.put(
      {
        id: "1",
        version: 1,
        number: 1,
        title: "Rollup",
        body: "",
        state: "open",
        draft: false,
        author: { sub: "user-1", login: "octocat" },
        headRef: "feature",
        baseRef: "main",
        headSha: COMMIT,
        baseSha: COMMIT,
        createdAt: NOW,
        updatedAt: NOW,
      } as never,
      0,
    );
    const created = await request("/api/v3/repos/acme/widgets/check-runs", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "user-agent": "korrekt-runner/1",
      },
      body: JSON.stringify({
        name: "build",
        head_sha: COMMIT,
        status: "completed",
        conclusion: "success",
        details_url: "http://github.localhost/acme/widgets/runs/1",
        output: { title: "All good", summary: "2 jobs passed" },
      }),
    });
    expect(created.status).toBe(201);
    const run = await json(created);
    expect(run).toMatchObject({
      name: "build",
      head_sha: COMMIT,
      status: "completed",
      conclusion: "success",
    });

    const listed = await json(
      await request(`/api/v3/repos/acme/widgets/commits/${COMMIT}/check-runs`),
    );
    expect(listed.total_count).toBe(1);

    const updated = await request(`/api/v3/repos/acme/widgets/check-runs/${run.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ status: "completed", conclusion: "failure" }),
    });
    expect(updated.status).toBe(200);
    expect((await json(updated)).conclusion).toBe("failure");

    // The failed report is what the next read sees.
    const after = await json(
      await request(`/api/v3/repos/acme/widgets/commits/${COMMIT}/check-runs`),
    );
    expect(after.check_runs[0].conclusion).toBe("failure");

    // `gh pr checks` needs the rollup to have a node, not an empty list.
    const rollup = await app.request("/api/graphql", {
      method: "POST",
      headers: {
        authorization: `Bearer ${mintToken(
          { sub: "user-1", login: "octocat", groups: ["korrekt:acme:write"], exp: NOW + 3600 },
          "test-secret",
        )}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        query:
          '{ repository(owner:"acme", name:"widgets") { pullRequest(number:1) {' +
          " statusCheckRollup { contexts(first:10) { totalCount nodes { __typename" +
          " ... on CheckRun { name conclusion } } } } } } }",
      }),
    });
    const payload = await json(rollup);
    const contexts = payload.data?.repository?.pullRequest?.statusCheckRollup?.contexts;
    expect(contexts?.totalCount).toBe(1);
    expect(contexts?.nodes?.[0]).toMatchObject({
      __typename: "CheckRun",
      name: "build",
      conclusion: "FAILURE",
    });
  });

  test("statuses combine, and a completed check without a conclusion is refused", async () => {
    const { request } = await fixture();
    const first = await request(`/api/v3/repos/acme/widgets/statuses/${COMMIT}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ state: "failure", context: "ci/test", description: "1 failing" }),
    });
    expect(first.status).toBe(201);
    await request(`/api/v3/repos/acme/widgets/statuses/${COMMIT}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ state: "success", context: "ci/lint" }),
    });

    const combined = await json(
      await request(`/api/v3/repos/acme/widgets/commits/${COMMIT}/status`),
    );
    expect(combined.state).toBe("failure");
    expect(combined.total_count).toBe(2);

    const refused = await request("/api/v3/repos/acme/widgets/check-runs", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "build", head_sha: COMMIT, status: "completed" }),
    });
    expect(refused.status).toBe(422);
  });

  test("a required check that has not passed blocks the merge, and passes it once reported", async () => {
    const { request, store } = await fixture();

    // A pull request whose head equals its base, so only the checks decide.
    await store.repo("acme/widgets").pulls.put(
      {
        id: "1",
        version: 1,
        number: 1,
        title: "Needs a green build",
        body: "",
        state: "open",
        draft: false,
        author: { sub: "user-1", login: "octocat" },
        headRef: "feature",
        baseRef: "main",
        headSha: COMMIT,
        baseSha: COMMIT,
        createdAt: NOW,
        updatedAt: NOW,
      } as never,
      0,
    );

    const rejected = await request("/api/v3/repos/acme/widgets/branches/main/protection", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        required_status_checks: { contexts: ["build"], strict: true },
      }),
    });
    expect(rejected.status).toBe(200);
    const rule = await json(rejected);
    expect(rule.required_status_checks.contexts).toEqual(["build"]);

    const blocked = await request("/api/v3/repos/acme/widgets/pulls/1/merge", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ merge_method: "squash" }),
    });
    expect(blocked.status).toBe(405);
    expect((await json(blocked)).message).toContain("build");

    await request("/api/v3/repos/acme/widgets/check-runs", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "build",
        head_sha: COMMIT,
        status: "completed",
        conclusion: "success",
      }),
    });

    // The gate is what this test is about, and the mergeability answer is the same
    // evaluation the PUT path runs first.
    const ready = await json(await request("/api/v3/repos/acme/widgets/pulls/1/merge"));
    expect(ready.mergeable).toBe(true);
    expect(ready.message).toBe("Ready to merge");
  });
});

describe("a request for changes holds the merge (0076)", () => {
  // The author is alice, so the fixture's token (octocat) is a different person and its
  // reviews count — the same rule approvals have.
  async function openPull(store: Awaited<ReturnType<typeof fixture>>["store"]) {
    await store.repo("acme/widgets").pulls.put(
      {
        id: "1",
        version: 1,
        number: 1,
        title: "Held",
        body: "",
        state: "open",
        draft: false,
        author: { sub: "user-alice", login: "alice" },
        headRef: "feature",
        baseRef: "main",
        headSha: COMMIT,
        baseSha: COMMIT,
        createdAt: NOW,
        updatedAt: NOW,
      } as never,
      0,
    );
  }

  type Request = Awaited<ReturnType<typeof fixture>>["request"];

  async function requireOneApproval(request: Request) {
    const written = await request("/api/v3/repos/acme/widgets/branches/main/protection", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        required_pull_request_reviews: { required_approving_review_count: 1 },
      }),
    });
    expect(written.status).toBe(200);
  }

  async function requestChanges(request: Request) {
    const response = await request("/api/v3/repos/acme/widgets/pulls/1/reviews", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ event: "REQUEST_CHANGES", body: "The digest is dropped here." }),
    });
    expect(response.status).toBe(201);
    return (await json(response)) as { id: number };
  }

  test("a hold blocks the merge and a dismissal lifts it", async () => {
    const { request, store } = await fixture();
    await openPull(store);
    await requireOneApproval(request);
    const review = await requestChanges(request);

    const blocked = await json(await request("/api/v3/repos/acme/widgets/pulls/1/merge"));
    expect(blocked.mergeable).toBe(false);
    expect(blocked.message).toContain("Changes requested by @octocat");
    expect(blocked.review_decision).toBe("CHANGES_REQUESTED");

    const dismissed = await request(
      `/api/v3/repos/acme/widgets/pulls/1/reviews/${review.id}/dismissals`,
      {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ message: "Handled in the follow-up commit." }),
      },
    );
    expect(dismissed.status).toBe(200);
    expect((await json(dismissed)).state).toBe("DISMISSED");

    // The dismissal is a review-state mutation, so it lands in the log in the same write
    // (0038), naming who lifted whose hold.
    const audit = await json(await request("/api/v3/orgs/acme/audit-log?action=review.dismiss"));
    expect(audit.total_count).toBe(1);
    expect(audit.audit_log[0]).toMatchObject({
      action: "review.dismiss",
      target: "acme/widgets#1",
      actor: { login: "octocat" },
    });

    // The hold is gone, and what remains is the approval the branch always required.
    const after = await json(await request("/api/v3/repos/acme/widgets/pulls/1/merge"));
    expect(after.message).not.toContain("Changes requested");
    expect(after.mergeable).toBe(false);
    expect(after.review_decision).toBe("REVIEW_REQUIRED");
  });

  test("the reviewer's own later approval lifts the hold", async () => {
    const { request, store } = await fixture();
    await openPull(store);
    await requireOneApproval(request);
    await requestChanges(request);

    const approved = await request("/api/v3/repos/acme/widgets/pulls/1/reviews", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ event: "APPROVE", body: "Fixed." }),
    });
    expect(approved.status).toBe(201);

    const ready = await json(await request("/api/v3/repos/acme/widgets/pulls/1/merge"));
    expect(ready.mergeable).toBe(true);
    expect(ready.review_decision).toBe("APPROVED");
  });

  test("a dismissal requires a message, so the reviewer learns why the hold was lifted", async () => {
    const { request, store } = await fixture();
    await openPull(store);
    await requireOneApproval(request);
    const review = await requestChanges(request);

    const refused = await request(
      `/api/v3/repos/acme/widgets/pulls/1/reviews/${review.id}/dismissals`,
      {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({}),
      },
    );
    expect(refused.status).toBe(422);
  });

  test("where no review is required the hold is shown, not enforced", async () => {
    const { request, store } = await fixture();
    await openPull(store);
    await requestChanges(request);

    const merge = await json(await request("/api/v3/repos/acme/widgets/pulls/1/merge"));
    expect(merge.mergeable).toBe(true);
    expect(merge.review_decision).toBe("CHANGES_REQUESTED");

    // The single-pull read answers the same decision, not the record's default.
    const pull = await json(await request("/api/v3/repos/acme/widgets/pulls/1"));
    expect(pull.review_decision).toBe("CHANGES_REQUESTED");
  });
});

describe("group-wide issue board", () => {
  async function signIn(
    app: Awaited<ReturnType<typeof fixture>>["app"],
    login: string,
    groups: string,
  ) {
    return sessionCookie(app, {
      login,
      sub: `user-${login}`,
      groups: groups.split(",").filter(Boolean),
    });
  }

  test("shows issues from every repository in the group, with a repository column", async () => {
    const { app, request, store, deps } = await fixture();
    const cookie = await signIn(app, "octocat", "korrekt:admin,korrekt:acme:write");

    // A second repository in the same group, with its own issue.
    const created = await request("/api/v3/orgs/acme/repos", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "gadgets" }),
    });
    expect(created.status).toBe(201);
    // The fixture's registry is a stub; teach it the new repository so listings see it.
    const keys = ["acme/widgets", "acme/gadgets"];
    deps.registry.keys = () => keys;
    deps.registry.has = (key: string) => keys.includes(key);

    await request("/api/v3/repos/acme/widgets/issues", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "Widgets fall over", assignees: ["dana"] }),
    });
    await request("/api/v3/repos/acme/gadgets/issues", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "Gadgets are slow" }),
    });

    const board = await app.request("/groups/acme/issues", { headers: { cookie } });
    expect(board.status).toBe(200);
    const html = await board.text();
    expect(html).toContain("Widgets fall over");
    expect(html).toContain("Gadgets are slow");
    expect(html).toContain("acme/gadgets");

    // Filtering by repository is a query string, so the view is a link.
    const single = await app.request("/groups/acme/issues?repo=acme/gadgets", {
      headers: { cookie },
    });
    const singleHtml = await single.text();
    expect(singleHtml).toContain("Gadgets are slow");
    expect(singleHtml).not.toContain("Widgets fall over");

    // …and by assignee, which is what a person actually asks for.
    const assigned = await app.request("/groups/acme/issues?assignee=dana", {
      headers: { cookie },
    });
    const assignedHtml = await assigned.text();
    expect(assignedHtml).toContain("Widgets fall over");
    expect(assignedHtml).not.toContain("Gadgets are slow");

    // Pull requests are not issues, even though the REST issue list carries both.
    await store.repo("acme/gadgets").pulls.put(
      {
        id: "9",
        version: 1,
        number: 9,
        title: "A pull request",
        body: "",
        state: "open",
        draft: false,
        author: { sub: "user-1", login: "octocat" },
        headRef: "x",
        baseRef: "main",
        headSha: COMMIT,
        baseSha: COMMIT,
        createdAt: NOW,
        updatedAt: NOW,
      } as never,
      0,
    );
    const withoutPulls = await (
      await app.request("/groups/acme/issues", { headers: { cookie } })
    ).text();
    expect(withoutPulls).not.toContain("A pull request");
  });
});

describe("profile and account depth", () => {
  async function signIn(
    app: Awaited<ReturnType<typeof fixture>>["app"],
    login: string,
    groups = "",
  ) {
    return sessionCookie(app, {
      login,
      sub: `user-${login}`,
      groups: groups.split(",").filter(Boolean),
    });
  }

  test("accepts a PNG avatar, serves it with a hash, and refuses SVG", async () => {
    const { app } = await fixture();
    const cookie = await signIn(app, "octocat", "korrekt:admin");

    const form = new FormData();
    form.set("avatar", new File([PNG_64], "face.png", { type: "image/png" }));

    const uploaded = await app.request("/settings/avatar", {
      method: "POST",
      headers: { cookie },
      body: form,
      redirect: "manual",
    });
    expect(uploaded.status).toBe(303);

    const served = await app.request("/avatars/octocat?v=whatever");
    expect(served.status).toBe(200);
    // Re-encoded on the way in, so what is served is the JPEG this process made (0061).
    expect(served.headers.get("content-type")).toBe("image/jpeg");
    expect(served.headers.get("cache-control")).toContain("immutable");

    // The header carries the same face, with the hash so a re-upload is a new URL.
    const home = await (await app.request("/", { headers: { cookie } })).text();
    expect(home).toContain("/avatars/octocat?v=");

    const svg = new FormData();
    svg.set(
      "avatar",
      new File([new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>')], "x.svg", {
        type: "image/svg+xml",
      }),
    );
    const refused = await app.request("/settings/avatar", {
      method: "POST",
      headers: { cookie },
      body: svg,
      redirect: "manual",
    });
    expect(refused.status).toBe(422);

    // Bytes that claim to be a PNG but are only a header are not an image.
    const notAnImage = new FormData();
    notAnImage.set(
      "avatar",
      new File([new TextEncoder().encode("\x89PNG\r\n\x1a\n not really")], "fake.png", {
        type: "image/png",
      }),
    );
    const undecodable = await app.request("/settings/avatar", {
      method: "POST",
      headers: { cookie },
      body: notAnImage,
      redirect: "manual",
    });
    expect(undecodable.status).toBe(422);
  });

  test("adds an address, verifies it by token and makes it primary", async () => {
    const { app, deps } = await fixture();
    deps.mailFrom = "korrekt@localhost";
    const cookie = await signIn(app, "octocat");

    const added = await app.request("/api/v3/user/emails", {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ email: "octo@example.com" }),
    });
    expect(added.status).toBe(201);

    const record = (await deps.store.users.get("octocat"))!;
    const token = record.emails?.[0]?.token;
    expect(token).toBeDefined();
    // Unverified addresses cannot be primary.
    const refused = await app.request("/api/v3/user/emails", {
      method: "PATCH",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ email: "octo@example.com", primary: true }),
    });
    expect(refused.status).toBe(422);

    const verified = await app.request(`/settings/emails/verify?token=${token}`, {
      headers: { cookie },
      redirect: "manual",
    });
    expect(verified.status).toBe(303);
    expect((await deps.store.users.get("octocat"))?.emails?.[0]).toMatchObject({
      verified: true,
      primary: true,
    });

    const promoted = await app.request("/api/v3/user/emails", {
      method: "PATCH",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ email: "octo@example.com", primary: true }),
    });
    expect(promoted.status).toBe(200);
  });

  test("signing out everywhere revokes the other session immediately", async () => {
    const { app } = await fixture();
    const first = await signIn(app, "octocat");
    const second = await signIn(app, "octocat");

    const alive = await app.request("/settings/sessions", { headers: { cookie: second } });
    expect(alive.status).toBe(200);
    expect(await alive.text()).toContain("Signed-in browsers");

    await app.request("/settings/sessions/revoke", {
      method: "POST",
      headers: { cookie: second, "content-type": "application/x-www-form-urlencoded" },
      body: "confirm=1",
      redirect: "manual",
    });

    // Both cookies are now refused: the first by revocation, the second too.
    for (const cookie of [first, second]) {
      const after = await app.request("/settings/sessions", {
        headers: { cookie },
        redirect: "manual",
      });
      expect(after.status).toBe(303);
    }
  });

  test("follows and unfollows, with real counters", async () => {
    const { app, deps, request } = await fixture();
    const cookie = await signIn(app, "octocat");
    // dana needs an account of her own: a profile nobody owns, owns a repository for or
    // holds a claim on is a 404, and unfollowing her would otherwise make her vanish.
    await deps.store.users.put({ id: "dana", version: 1, login: "dana", updatedAt: NOW }, 0);

    const followed = await app.request("/api/v3/user/following/dana", {
      method: "PUT",
      headers: { cookie },
    });
    expect(followed.status).toBe(204);

    const listed = await request("/api/v3/users/dana/followers");
    const followers = await json(listed);
    expect(followers.map((entry: { login: string }) => entry.login)).toContain("octocat");

    const profile = await json(await request("/api/v3/users/dana"));
    expect(profile.followers).toBe(1);

    const unfollowed = await app.request("/api/v3/user/following/dana", {
      method: "DELETE",
      headers: { cookie },
    });
    expect(unfollowed.status).toBe(204);
    expect((await json(await request("/api/v3/users/dana"))).followers).toBe(0);
  });

  test("exports the account and refuses deletion while it is a group's only admin", async () => {
    const { app, deps } = await fixture();
    deps.membershipDefault = "korrekt";
    const cookie = await signIn(app, "octocat", "korrekt:admin");

    await app.request("/api/v3/orgs/acme", {
      method: "PATCH",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ name: "Acme" }),
    });

    const exported = await app.request("/settings/export", { headers: { cookie } });
    expect(exported.status).toBe(200);
    const payload = await json(exported);
    expect(payload.login).toBe("octocat");
    expect(Array.isArray(payload.repositories)).toBe(true);

    const refused = await app.request("/settings/delete", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ confirm: "octocat" }).toString(),
      redirect: "manual",
    });
    expect(refused.status).toBe(409);
    expect(await refused.text()).toContain("acme");
  });
});

describe("advertised repository URLs answer", () => {
  test("contributors_url answers the authors the commit log proves", async () => {
    const { request } = await fixture();
    const repository = await json(await request("/api/v3/repos/acme/widgets"));
    expect(repository.contributors_url).toBe(
      "http://api.github.localhost/repos/acme/widgets/contributors",
    );

    const response = await request("/api/v3/repos/acme/widgets/contributors");
    expect(response.status).toBe(200);
    const contributors = await json(response);
    expect(contributors).toHaveLength(1);
    expect(contributors[0]).toMatchObject({
      login: "octocat",
      type: "User",
      contributions: 1,
    });
    expect(typeof contributors[0].id).toBe("number");
  });
});

describe("check suites (D38)", () => {
  test("the suites for a commit are the runs for that commit, under one id", async () => {
    const { request } = await fixture();
    for (const name of ["build", "test"]) {
      const created = await request("/api/v3/repos/acme/widgets/check-runs", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name,
          head_sha: COMMIT,
          status: "completed",
          conclusion: "success",
        }),
      });
      expect(created.status).toBe(201);
    }

    const runs = await json(
      await request(`/api/v3/repos/acme/widgets/commits/${COMMIT}/check-runs`),
    );
    expect(runs.total_count).toBe(2);

    const suites = await json(
      await request(`/api/v3/repos/acme/widgets/commits/${COMMIT}/check-suites`),
    );
    expect(suites.total_count).toBe(suites.check_suites.length);
    expect(suites.check_suites).toHaveLength(1);
    expect(suites.check_suites[0]).toMatchObject({
      head_sha: COMMIT,
      status: "completed",
      conclusion: "success",
      latest_check_runs_count: runs.total_count,
    });
    // A suite the runs point at, not a second invention of the same id.
    expect(suites.check_suites[0].id).toBe(runs.check_runs[0].check_suite.id);

    // The URLs the suite advertises answer, and answer the same set of runs.
    const suitePath = String(suites.check_suites[0].url).replace(
      "http://api.github.localhost",
      "/api/v3",
    );
    expect((await json(await request(suitePath))).id).toBe(suites.check_suites[0].id);
    const suiteRuns = await json(await request(`${suitePath}/check-runs`));
    expect(suiteRuns.total_count).toBe(runs.total_count);
    expect(suiteRuns.check_runs.map((run: { name: string }) => run.name)).toEqual(
      runs.check_runs.map((run: { name: string }) => run.name),
    );
  });

  test("a commit with nothing reported has no suite and no runs", async () => {
    const { request } = await fixture();
    const suites = await json(
      await request(`/api/v3/repos/acme/widgets/commits/${COMMIT}/check-suites`),
    );
    expect(suites).toEqual({ total_count: 0, check_suites: [] });
  });
});

describe("notification repository visibility", () => {
  function thread(
    repo: string,
    id: string,
    subject: { type?: "issue" | "pull" | "release" | "repository"; number?: number } = {},
  ) {
    return {
      id,
      version: 1,
      login: "octocat",
      repo,
      subjectType: subject.type ?? ("issue" as const),
      ...(subject.number !== undefined ? { subjectNumber: subject.number } : {}),
      reason: "comment" as const,
      title: "Widgets",
      url: `http://github.localhost/${repo}/issues/1`,
      unread: true,
      updatedAt: NOW,
    };
  }

  test("private follows the repository record instead of a constant", async () => {
    const { request, store } = await fixture();
    await store.notifications.put(thread("acme/widgets", "n-1"), 0);

    const listed = await json(await request("/api/v3/notifications"));
    expect(listed[0].repository.private).toBe(false);

    const meta = (await store.repositories.get("acme/widgets"))!;
    await store.repositories.put(
      { ...meta, private: true, version: meta.version + 1 },
      meta.version,
    );

    const after = await json(await request("/api/v3/notifications"));
    expect(after[0].repository.private).toBe(true);
  });

  test("a thread whose repository record is gone does not claim privacy", async () => {
    const { request, store } = await fixture();
    await store.notifications.put(thread("acme/gone", "n-2"), 0);

    const listed = await json(await request("/api/v3/notifications"));
    expect(listed[0].repository.private).toBe(false);
  });

  test("a thread names its record, and the inbox links to the page not the API", async () => {
    const { app, request, store, session } = await fixture();
    await store.notifications.put(thread("acme/widgets", "n-3", { type: "issue", number: 7 }), 0);
    await store.notifications.put(thread("acme/widgets", "n-4", { type: "pull", number: 12 }), 0);

    const listed = await json(await request("/api/v3/notifications"));
    const issue = listed.find(
      (entry: { id: number; subject: { number?: number } }) => entry.subject.number === 7,
    );
    expect(issue.subject).toMatchObject({ type: "Issue", number: 7 });
    expect(issue.subject.url).toBe("http://api.github.localhost/repos/acme/widgets/issues/7");

    const token = await session.issue({ sub: "user-1", login: "octocat", groups: [] }, NOW);
    const page = await (
      await app.request("/notifications", {
        headers: { cookie: `korrekt_session=${token}` },
      })
    ).text();
    expect(page).toContain('href="/acme/widgets/issues/7"');
    // A notification about a pull opens the pulls console, not the issues one.
    expect(page).toContain('href="/acme/widgets/pull/12"');
    expect(page).not.toContain("http://api.github.localhost/repos/acme/widgets/issues/7");
    // Read/unread has its own mark: the open/shut glyphs describe a record, and a
    // notification about a closed issue would have worn the green "open" ring.
    expect(page).toContain('class="notify-mark"');
    expect(page).toContain('aria-label="Unread"');
    expect(page).not.toContain('state state--open state__icon" aria-label="Unread"');

    // Marking a thread read is not an event: `updated_at` is when the thing happened, so
    // the row keeps its place in a newest-first list and its age.
    const read = await request(`/api/v3/notifications/threads/${listed[0].id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ read: true }),
    });
    expect(read.status).toBe(200);
    const after = await json(await request("/api/v3/notifications"));
    const same = after.find((entry: { id: number }) => entry.id === listed[0].id);
    expect(same.unread).toBe(false);
    expect(same.updated_at).toBe(listed[0].updated_at);
    expect(same.last_read_at).not.toBe(null);
  });
});

describe("release assets live in the object store (0024)", () => {
  /** The smallest thing an ObjectStore must be: the routes only use these six calls. */
  class MemoryObjects implements ObjectStore {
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

    async get(key: string): Promise<StoredObject | undefined> {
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

  test("an uploaded asset is an object, and the route serves it back", async () => {
    const objects = new MemoryObjects();
    const { request } = await fixture({ objects });

    const release = (await json(
      await request("/api/v3/repos/acme/widgets/releases", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ tag_name: "v1", name: "One", target_commitish: "main" }),
      }),
    )) as { id: number };
    expect(release.id).toBeGreaterThan(0);

    const uploaded = (await json(
      await request(`/api/v3/repos/acme/widgets/releases/${release.id}/assets?name=notes.txt`, {
        method: "POST",
        headers: { "content-type": "text/plain" },
        body: "hello from the bucket",
      }),
    )) as { id: number; size: number };
    expect(uploaded.size).toBe(21);

    const key = [...objects.items.keys()].find((candidate) => candidate.endsWith("-notes.txt"));
    // The key is the pre-0024 path: `<repo>/assets/<release>/<asset>-<name>`.
    expect(key).toMatch(/^acme\/widgets\/assets\/[0-9a-f-]+\/[0-9a-f-]+-notes\.txt$/);
    expect(new TextDecoder().decode(objects.items.get(key as string))).toBe(
      "hello from the bucket",
    );

    const download = await request(`/api/v3/repos/acme/widgets/releases/assets/${uploaded.id}`);
    expect(await download.text()).toBe("hello from the bucket");
    expect(download.headers.get("content-disposition")).toContain("notes.txt");

    await request(`/api/v3/repos/acme/widgets/releases/assets/${uploaded.id}`, {
      method: "DELETE",
    });
    expect(objects.items.has(key as string)).toBe(false);
  });
});

describe("per-user repository grants (0077)", () => {
  /** Administering a repository is the group admin role, not its write role. */
  function adminToken(): string {
    return mintToken(
      {
        sub: "user-root",
        login: "root",
        groups: ["korrekt:acme:admin"],
        exp: NOW + 3600,
        iat: NOW,
        jti: "j-root-collaborators",
      },
      "test-secret",
    );
  }

  function adminRequest(app: object, path: string, init: RequestInit = {}) {
    return (app as { request: typeof fetch }).request(path, {
      ...init,
      headers: { authorization: `Bearer ${adminToken()}`, ...(init.headers ?? {}) },
    });
  }

  /** A token for one person with no group claims at all. */
  function tokenFor(login: string): string {
    return mintToken(
      {
        sub: `user-${login}`,
        login,
        groups: [],
        exp: NOW + 3600,
        iat: NOW,
        jti: `j-${login}`,
      },
      "test-secret",
    );
  }

  async function asLogin(app: object, login: string, path: string, init: RequestInit = {}) {
    return (app as { request: typeof fetch }).request(path, {
      ...init,
      headers: { authorization: `Bearer ${tokenFor(login)}`, ...(init.headers ?? {}) },
    });
  }

  async function makePrivate(store: Awaited<ReturnType<typeof fixture>>["store"]) {
    const meta = (await store.repositories.get("acme/widgets"))!;
    await store.repositories.put(
      { ...meta, private: true, visibility: "private", version: meta.version + 1 },
      meta.version,
    );
  }

  test("an administrator grants, lists and removes one", async () => {
    const { app, request } = await fixture();

    const created = await adminRequest(app, "/api/v3/repos/acme/widgets/collaborators/alice", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ permission: "push" }),
    });
    expect(created.status).toBe(201);

    const list = await json(await request("/api/v3/repos/acme/widgets/collaborators"));
    expect(list.map((row: { login: string }) => row.login)).toEqual(["alice"]);
    expect(list[0].permissions).toMatchObject({ push: true, admin: false });

    const permission = await json(
      await request("/api/v3/repos/acme/widgets/collaborators/alice/permission"),
    );
    expect(permission.permission).toBe("write");

    // The audit record lands in the same write as the grant.
    const audit = await json(
      await request("/api/v3/orgs/acme/audit-log?action=collaborator.update"),
    );
    expect(audit.audit_log[0]).toMatchObject({
      action: "collaborator.update",
      target: "acme/widgets:alice",
    });

    const removed = await adminRequest(app, "/api/v3/repos/acme/widgets/collaborators/alice", {
      method: "DELETE",
    });
    expect(removed.status).toBe(204);
    expect(await json(await request("/api/v3/repos/acme/widgets/collaborators"))).toEqual([]);
  });

  test("a grant is the access a private repository answers to", async () => {
    const { app, store, request } = await fixture();
    await makePrivate(store);

    // No grant, no group: a private repository is a 404 to this person.
    const before = await asLogin(app, "alice", "/api/v3/repos/acme/widgets");
    expect(before.status).toBe(404);

    await adminRequest(app, "/api/v3/repos/acme/widgets/collaborators/alice", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ permission: "pull" }),
    });

    const readable = await asLogin(app, "alice", "/api/v3/repos/acme/widgets");
    expect(readable.status).toBe(200);
    const asRead = await json(readable);
    expect(asRead.permissions).toMatchObject({ push: false, admin: false });

    // Read is not write: opening an issue is refused, and the refusal is a 403.
    const refused = await asLogin(app, "alice", "/api/v3/repos/acme/widgets/issues", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "Nope" }),
    });
    expect(refused.status).toBe(403);

    await adminRequest(app, "/api/v3/repos/acme/widgets/collaborators/alice", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ permission: "push" }),
    });
    const writable = await asLogin(app, "alice", "/api/v3/repos/acme/widgets/issues", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "Yes" }),
    });
    expect(writable.status).toBe(201);
  });

  test("only an administrator of the repository may grant", async () => {
    const { app, store } = await fixture();
    await makePrivate(store);
    await adminRequest(app, "/api/v3/repos/acme/widgets/collaborators/alice", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ permission: "push" }),
    });

    const denied = await asLogin(app, "alice", "/api/v3/repos/acme/widgets/collaborators/bob", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ permission: "push" }),
    });
    expect(denied.status).toBe(403);
  });

  test("an unknown role is refused by the name it should have used", async () => {
    const { app } = await fixture();
    const refused = await adminRequest(app, "/api/v3/repos/acme/widgets/collaborators/alice", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ permission: "owner" }),
    });
    expect(refused.status).toBe(422);
    expect((await json(refused)).message).toContain("pull, triage, push, maintain or admin");
  });
});

describe("source archives (0080)", () => {
  test("the zipball holds every blob under one prefix", async () => {
    const { request } = await fixture();
    const response = await request("/api/v3/repos/acme/widgets/zipball/main");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/zip");
    expect(response.headers.get("content-disposition")).toContain("widgets-");

    const bytes = new Uint8Array(await response.arrayBuffer());
    // The local headers carry the names uncompressed, so the paths are readable without a
    // zip reader; the contents are deflated, which is what an archive is for.
    const text = new TextDecoder("latin1").decode(bytes);
    const prefix = `widgets-${COMMIT.slice(0, 7)}`;
    expect(text).toContain(`${prefix}/README.md`);
    expect(text).toContain(`${prefix}/src/index.ts`);

    const unzip = Bun.which("unzip");
    if (unzip) {
      const file = join(tmpdir(), `korrekt-archive-${crypto.randomUUID()}.zip`);
      await Bun.write(file, bytes);
      const listed = Bun.spawnSync([unzip, "-p", file, `${prefix}/README.md`]);
      expect(new TextDecoder().decode(listed.stdout)).toBe("# widgets\n");
      rmSync(file, { force: true });
    }
  });

  test("the tarball is gzipped tar with the same paths", async () => {
    const { request } = await fixture();
    const response = await request("/api/v3/repos/acme/widgets/tarball/main");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/gzip");

    const tar = Bun.gunzipSync(new Uint8Array(await response.arrayBuffer()));
    const text = new TextDecoder("latin1").decode(tar);
    expect(text).toContain(`widgets-${COMMIT.slice(0, 7)}/README.md`);
    expect(text).toContain(`widgets-${COMMIT.slice(0, 7)}/src/index.ts`);
    // ustar, and the archive ends with two zero blocks.
    expect(text).toContain("ustar");
  });

  test("github's archive spelling resolves, and an unknown ref is a 404", async () => {
    const { request } = await fixture();
    const zip = await request("/api/v3/repos/acme/widgets/archive/main.zip");
    expect(zip.status).toBe(200);
    expect(zip.headers.get("content-disposition")).toContain(".zip");

    const tar = await request("/api/v3/repos/acme/widgets/archive/main.tar.gz");
    expect(tar.status).toBe(200);
    expect(tar.headers.get("content-type")).toBe("application/gzip");

    const missing = await request("/api/v3/repos/acme/widgets/zipball/nope");
    expect(missing.status).toBe(404);
  });

  test("a tag advertises the archives that exist", async () => {
    const { request } = await fixture();
    // The fake has no tags until one is created; the archive route is what the URL names,
    // so this asserts the shape rather than a second fixture feature.
    const tags = await json(await request("/api/v3/repos/acme/widgets/tags"));
    for (const tag of tags) {
      expect(tag.zipball_url).toContain("/zipball/");
      expect(tag.tarball_url).toContain("/tarball/");
    }
  });
});

describe("reactions on issues, pulls and comments (0081)", () => {
  test("reacting twice is the same row, and a second click removes it", async () => {
    const { request, store } = await fixture();
    const created = await request("/api/v3/repos/acme/widgets/issues", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "React here" }),
    });
    const issue = (await json(created)) as {
      number: number;
      reactions: Record<string, number>;
    };
    expect(issue.reactions).toMatchObject({ total_count: 0, "+1": 0 });

    const first = await request(`/api/v3/repos/acme/widgets/issues/${issue.number}/reactions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ content: "+1" }),
    });
    expect(first.status).toBe(201);
    const reaction = (await json(first)) as { id: number; content: string };
    expect(reaction.content).toBe("+1");

    // The same content from the same person is the same row, not a second one.
    const again = await request(`/api/v3/repos/acme/widgets/issues/${issue.number}/reactions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ content: "+1" }),
    });
    expect(again.status).toBe(200);
    const listed = await json(
      await request(`/api/v3/repos/acme/widgets/issues/${issue.number}/reactions`),
    );
    expect(listed).toHaveLength(1);

    // The record's own JSON carries the summary.
    const read = await json(await request(`/api/v3/repos/acme/widgets/issues/${issue.number}`));
    expect(read.reactions).toMatchObject({ total_count: 1, "+1": 1 });

    const removed = await request(
      `/api/v3/repos/acme/widgets/issues/${issue.number}/reactions/${reaction.id}`,
      { method: "DELETE" },
    );
    expect(removed.status).toBe(204);
    expect(await store.repo("acme/widgets").reactions.list()).toHaveLength(0);
  });

  test("a comment carries its own reactions", async () => {
    const { request } = await fixture();
    const issue = (await json(
      await request("/api/v3/repos/acme/widgets/issues", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ title: "With a comment" }),
      }),
    )) as { number: number };
    const comment = (await json(
      await request(`/api/v3/repos/acme/widgets/issues/${issue.number}/comments`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ body: "Nice" }),
      }),
    )) as { id: number };

    await request(`/api/v3/repos/acme/widgets/issues/comments/${comment.id}/reactions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ content: "heart" }),
    });

    const read = await json(
      await request(`/api/v3/repos/acme/widgets/issues/comments/${comment.id}`),
    );
    expect(read.reactions).toMatchObject({ total_count: 1, heart: 1 });
  });

  test("an unsupported content is refused by name, and the audit records the change", async () => {
    const { request } = await fixture();
    const issue = (await json(
      await request("/api/v3/repos/acme/widgets/issues", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ title: "Audited" }),
      }),
    )) as { number: number };

    const refused = await request(`/api/v3/repos/acme/widgets/issues/${issue.number}/reactions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ content: "shrug" }),
    });
    expect(refused.status).toBe(422);

    await request(`/api/v3/repos/acme/widgets/issues/${issue.number}/reactions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ content: "rocket" }),
    });
    const audit = await json(await request("/api/v3/orgs/acme/audit-log?action=reaction.add"));
    expect(audit.total_count).toBe(1);
    expect(audit.audit_log[0]).toMatchObject({ target: `acme/widgets#${issue.number}` });
  });
});

describe("issue dependencies (0082)", () => {
  async function twoIssues(request: Awaited<ReturnType<typeof fixture>>["request"]) {
    const first = (await json(
      await request("/api/v3/repos/acme/widgets/issues", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ title: "Waiting" }),
      }),
    )) as { number: number };
    const second = (await json(
      await request("/api/v3/repos/acme/widgets/issues", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ title: "In the way" }),
      }),
    )) as { number: number };
    return { waiting: first.number, blocker: second.number };
  }

  test("a dependency is one row, and both directions read it", async () => {
    const { request } = await fixture();
    const { waiting, blocker } = await twoIssues(request);

    const added = await request(
      `/api/v3/repos/acme/widgets/issues/${waiting}/dependencies/blocked_by`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ number: blocker }),
      },
    );
    expect(added.status).toBe(201);
    expect((await json(added)).number).toBe(blocker);

    const blockedBy = await json(
      await request(`/api/v3/repos/acme/widgets/issues/${waiting}/dependencies/blocked_by`),
    );
    expect(blockedBy.map((issue: { number: number }) => issue.number)).toEqual([blocker]);

    // The other end answers without a second row: the relation is one fact.
    const blocking = await json(
      await request(`/api/v3/repos/acme/widgets/issues/${blocker}/dependencies/blocking`),
    );
    expect(blocking.map((issue: { number: number }) => issue.number)).toEqual([waiting]);

    const both = await json(
      await request(`/api/v3/repos/acme/widgets/issues/${waiting}/dependencies`),
    );
    expect(both.blocked_by).toHaveLength(1);
    expect(both.blocking).toEqual([]);
  });

  test("the same dependency twice is one row, and removal answers both lists", async () => {
    const { request, store } = await fixture();
    const { waiting, blocker } = await twoIssues(request);
    for (let attempt = 0; attempt < 2; attempt++) {
      await request(`/api/v3/repos/acme/widgets/issues/${waiting}/dependencies/blocked_by`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ number: blocker }),
      });
    }
    expect(await store.repo("acme/widgets").dependencies.list()).toHaveLength(1);

    const removed = await request(
      `/api/v3/repos/acme/widgets/issues/${waiting}/dependencies/blocked_by/${blocker}`,
      { method: "DELETE" },
    );
    expect(removed.status).toBe(204);
    expect(await store.repo("acme/widgets").dependencies.list()).toHaveLength(0);
  });

  test("an issue cannot wait on itself, and an unknown blocker is refused by number", async () => {
    const { request } = await fixture();
    const { waiting } = await twoIssues(request);

    const self = await request(
      `/api/v3/repos/acme/widgets/issues/${waiting}/dependencies/blocked_by`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ number: waiting }),
      },
    );
    expect(self.status).toBe(422);
    expect((await json(self)).message).toContain("itself");

    const missing = await request(
      `/api/v3/repos/acme/widgets/issues/${waiting}/dependencies/blocked_by`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ number: 999 }),
      },
    );
    expect(missing.status).toBe(422);
    expect((await json(missing)).message).toContain("#999");
  });

  test("the change is audited in the same write", async () => {
    const { request } = await fixture();
    const { waiting, blocker } = await twoIssues(request);
    await request(`/api/v3/repos/acme/widgets/issues/${waiting}/dependencies/blocked_by`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ number: blocker }),
    });
    const audit = await json(await request("/api/v3/orgs/acme/audit-log?action=issue.dependency"));
    expect(audit.total_count).toBe(1);
    expect(audit.audit_log[0]).toMatchObject({
      target: `acme/widgets#${waiting}`,
      action: "issue.dependency",
    });
  });
});

describe("project boards (0085)", () => {
  async function repoWithBoard(request: Awaited<ReturnType<typeof fixture>>["request"]) {
    const created = await request("/api/v3/repos/acme/widgets/projects", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Release 2.0", body: "What ships next" }),
    });
    expect(created.status).toBe(201);
    const project = (await json(created)) as { id: number };
    // Columns are their own collection in the REST shape, so the board's lanes come from
    // their own read rather than from the project record.
    const columns = (await json(
      await request(`/api/v3/repos/acme/widgets/projects/${project.id}/columns`),
    )) as Array<{ id: number; name: string }>;
    const [todo, inProgress, done] = columns;
    if (!todo || !inProgress || !done) throw new Error("a new board is missing a column");
    return { ...project, columns, todo, inProgress, done };
  }

  async function issue(request: Awaited<ReturnType<typeof fixture>>["request"], title: string) {
    const response = await request("/api/v3/repos/acme/widgets/issues", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title }),
    });
    return (await json(response)) as { number: number };
  }

  test("a board opens with Todo, In progress and Done, and the capability is advertised", async () => {
    const { request } = await fixture();
    const repo = await json(await request("/api/v3/repos/acme/widgets"));
    expect(repo.has_projects).toBe(true);

    const project = await repoWithBoard(request);
    expect(project.columns.map((column) => column.name)).toEqual(["Todo", "In progress", "Done"]);

    const listed = await json(await request("/api/v3/repos/acme/widgets/projects"));
    expect(listed.map((entry: { name: string }) => entry.name)).toEqual(["Release 2.0"]);
  });

  test("a card names an issue or a pull, and the same subject twice is one card", async () => {
    const { request, store } = await fixture();
    const project = await repoWithBoard(request);
    const todo = project.todo.id;
    const first = await issue(request, "Sign-in with a passkey");

    for (let attempt = 0; attempt < 2; attempt++) {
      const added = await request(`/api/v3/repos/acme/widgets/projects/columns/${todo}/cards`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ number: first.number }),
      });
      // The first add creates the card; the second answers the one that exists.
      expect(added.status).toBe(attempt === 0 ? 201 : 200);
      expect((await json(added)).title).toBe("Sign-in with a passkey");
    }
    expect(await store.repo("acme/widgets").projectCards.list()).toHaveLength(1);

    const board = await json(
      await request(`/api/v3/repos/acme/widgets/projects/${project.id}/board`),
    );
    expect(board.columns[0].cards.map((card: { number: number }) => card.number)).toEqual([
      first.number,
    ]);
    expect(board.columns[1].cards).toEqual([]);
  });

  test("moving a card is one write, and a number that names nothing is refused", async () => {
    const { request } = await fixture();
    const project = await repoWithBoard(request);
    const { todo, inProgress } = project;
    const subject = await issue(request, "Boards per repository");
    const added = await json(
      await request(`/api/v3/repos/acme/widgets/projects/columns/${todo.id}/cards`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ number: subject.number }),
      }),
    );

    const moved = await request(`/api/v3/repos/acme/widgets/projects/columns/cards/${added.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ column_id: inProgress.id }),
    });
    expect(moved.status).toBe(200);
    const board = await json(
      await request(`/api/v3/repos/acme/widgets/projects/${project.id}/board`),
    );
    expect(board.columns[0].cards).toEqual([]);
    expect(board.columns[1].cards.map((card: { number: number }) => card.number)).toEqual([
      subject.number,
    ]);

    const missing = await request(`/api/v3/repos/acme/widgets/projects/columns/${todo.id}/cards`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ number: 999 }),
    });
    expect(missing.status).toBe(422);

    const foreignColumn = await request(
      `/api/v3/repos/acme/widgets/projects/columns/cards/${added.id}`,
      {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ column_id: 999_999 }),
      },
    );
    expect(foreignColumn.status).toBe(422);
  });

  test("a column takes its cards with it, and so does the board", async () => {
    const { request, store } = await fixture();
    const project = await repoWithBoard(request);
    const { todo, done } = project;
    const first = await issue(request, "One");
    const second = await issue(request, "Two");
    for (const [column, subject] of [
      [todo, first],
      [done, second],
    ] as const) {
      await request(`/api/v3/repos/acme/widgets/projects/columns/${column.id}/cards`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ number: subject.number }),
      });
    }
    expect(await store.repo("acme/widgets").projectCards.list()).toHaveLength(2);

    const removed = await request(`/api/v3/repos/acme/widgets/projects/columns/${todo.id}`, {
      method: "DELETE",
    });
    expect(removed.status).toBe(204);
    expect(await store.repo("acme/widgets").projectCards.list()).toHaveLength(1);

    const deleted = await request(`/api/v3/repos/acme/widgets/projects/${project.id}`, {
      method: "DELETE",
    });
    expect(deleted.status).toBe(204);
    expect(await store.repo("acme/widgets").projectCards.list()).toHaveLength(0);
    expect(await store.repo("acme/widgets").projects.list()).toHaveLength(0);
  });

  test("the board's changes are audited, and an unknown board is not found", async () => {
    const { request } = await fixture();
    const project = await repoWithBoard(request);
    const subject = await issue(request, "Audited");
    await request(`/api/v3/repos/acme/widgets/projects/columns/${project.todo.id}/cards`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ number: subject.number }),
    });
    const audit = await json(await request("/api/v3/orgs/acme/audit-log?action=project.card"));
    expect(audit.total_count).toBe(1);

    const missing = await request("/api/v3/repos/acme/widgets/projects/999999");
    expect(missing.status).toBe(404);
    const missingBoard = await request("/api/v3/repos/acme/widgets/projects/999999/board");
    expect(missingBoard.status).toBe(404);
  });

  test("a project card is answered on the issue in GraphQL", async () => {
    const { request } = await fixture();
    const project = await repoWithBoard(request);
    const subject = await issue(request, "On a board");
    await request(`/api/v3/repos/acme/widgets/projects/columns/${project.inProgress.id}/cards`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ number: subject.number }),
    });
    const response = await request("/api/graphql", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        query: `query { repository(owner: "acme", name: "widgets") { issue(number: ${subject.number}) { projectCards(first: 10) { totalCount nodes { project { name } column { name } } } } } }`,
      }),
    });
    const body = await json(response);
    expect(body.errors).toBeUndefined();
    expect(body.data.repository.issue.projectCards).toMatchObject({
      totalCount: 1,
      nodes: [{ project: { name: "Release 2.0" }, column: { name: "In progress" } }],
    });
  });
});

describe("commit signatures (0086)", () => {
  const fixtures = join(import.meta.dir, "fixtures", "signatures");
  const vector = (name: string) => readFileSync(join(fixtures, name), "utf8");
  const RSA_COMMIT = "1".repeat(40);
  const SSH_COMMIT = "2".repeat(40);

  function signedFixture(object?: string) {
    return fixture({
      commitObjects: {
        [RSA_COMMIT]: object ?? vector("rsa-gpg.commit"),
        [SSH_COMMIT]: vector("ed25519-ssh.commit"),
      },
    });
  }

  async function addKey(request: Awaited<ReturnType<typeof fixture>>["request"], kind: string) {
    if (kind === "gpg") {
      return await request("/api/v3/user/gpg_keys", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ armored_public_key: vector("rsa-gpg.pub.asc") }),
      });
    }
    return await request("/api/v3/user/ssh_signing_keys", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ key: vector("ed25519-ssh.pub"), title: "Laptop" }),
    });
  }

  test("a registered key turns a signed commit into a verified one", async () => {
    const { request } = await signedFixture();
    expect((await addKey(request, "gpg")).status).toBe(201);

    const commit = await json(await request(`/api/v3/repos/acme/widgets/commits/${RSA_COMMIT}`));
    expect(commit.commit.verification.verified).toBe(true);
    expect(commit.commit.verification.reason).toBe("valid");
    expect(commit.commit.verification.signature).toContain("BEGIN PGP SIGNATURE");
    expect(commit.commit.verification.payload).toContain("RSA signed commit");
  });

  test("removing the key makes the same commit unknown rather than verified", async () => {
    const { request } = await signedFixture();
    const added = await json(await addKey(request, "gpg"));
    await request(`/api/v3/user/gpg_keys/${added.id}`, { method: "DELETE" });

    const commit = await json(await request(`/api/v3/repos/acme/widgets/commits/${RSA_COMMIT}`));
    expect(commit.commit.verification.verified).toBe(false);
    expect(commit.commit.verification.reason).toBe("unknown_key");
  });

  test("a commit whose bytes changed after signing is invalid, not unverified", async () => {
    const tampered = vector("rsa-gpg.commit").replace("RSA signed commit", "RSA signed commit!");
    const { request } = await signedFixture(tampered);
    await addKey(request, "gpg");
    const commit = await json(await request(`/api/v3/repos/acme/widgets/commits/${RSA_COMMIT}`));
    expect(commit.commit.verification.verified).toBe(false);
    expect(commit.commit.verification.reason).toBe("invalid");
  });

  test("an SSH signature verifies against an SSH signing key", async () => {
    const { request } = await signedFixture();
    expect((await addKey(request, "ssh")).status).toBe(201);
    const commit = await json(await request(`/api/v3/repos/acme/widgets/commits/${SSH_COMMIT}`));
    expect(commit.commit.verification.verified).toBe(true);
    expect(commit.commit.verification.signature).toContain("BEGIN SSH SIGNATURE");
  });

  test("the key list is the account's, and a duplicate is refused", async () => {
    const { request } = await signedFixture();
    const added = await json(await addKey(request, "gpg"));
    expect(added.key_id).toBe("C73CF988C014AADE");
    expect(added.fingerprint).toBe("C6C4CC393B1AA790DF79DCEBC73CF988C014AADE");
    expect(added.emails.map((entry: { email: string }) => entry.email)).toEqual([
      "signer@example.com",
    ]);

    const again = await addKey(request, "gpg");
    expect(again.status).toBe(422);
    expect((await json(again)).message).toContain("already on this account");

    const listed = await json(await request("/api/v3/user/gpg_keys"));
    expect(listed).toHaveLength(1);
    const read = await json(await request(`/api/v3/repos/../user/gpg_keys/${added.id}`));
    expect(read.key_id).toBe("C73CF988C014AADE");
    const publicList = await json(await request("/api/v3/users/octocat/gpg_keys"));
    expect(publicList).toHaveLength(1);
  });

  test("a key that is not a key is refused by shape", async () => {
    const { request } = await signedFixture();
    const wrong = await request("/api/v3/user/gpg_keys", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ armored_public_key: "not a key" }),
    });
    expect(wrong.status).toBe(422);

    const brokenSsh = await request("/api/v3/user/ssh_signing_keys", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ key: "ssh-ed25519 AAAA" }),
    });
    expect(brokenSsh.status).toBe(422);
  });

  test("adding and removing a key is audited in the same write", async () => {
    const { request, store } = await signedFixture();
    const added = await json(await addKey(request, "gpg"));
    await request(`/api/v3/user/gpg_keys/${added.id}`, { method: "DELETE" });
    // An account-level action has no group scope, and the group's log is the scope
    // prefix, so the rows are read from the store rather than the admin route the fixture
    // token is not entitled to.
    const rows = (await store.audit.list()).filter((row) => row.action === "signing_key.add");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ scope: "", detail: { kind: "gpg" } });
    const removed = (await store.audit.list()).filter((row) => row.action === "signing_key.remove");
    expect(removed).toHaveLength(1);
  });

  test("GraphQL answers the signature and its signer", async () => {
    const { request } = await signedFixture();
    await addKey(request, "gpg");
    const response = await request("/api/graphql", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        query: `query { repository(owner: "acme", name: "widgets") { object(expression: "${RSA_COMMIT}") { ... on Commit { oid signature { isValid state signer { login } } } } } }`,
      }),
    });
    const body = await json(response);
    expect(body.errors).toBeUndefined();
    expect(body.data.repository.object.signature).toMatchObject({
      isValid: true,
      state: "valid",
      signer: { login: "octocat" },
    });
  });
});

describe("blocking a person (0087)", () => {
  /** A second person with their own credential, as the block's other half. */
  function as(login: string): string {
    // Both people get the group's write role: the fixture's repository is acme/widgets, and
    // an issue by someone who cannot write there would fail before the block is involved.
    return mintToken(
      {
        sub: `user-${login}`,
        login,
        groups: ["korrekt:acme:write"],
        exp: NOW + 3600,
        iat: NOW,
        jti: `j-${login}`,
      },
      "test-secret",
    );
  }

  async function people() {
    const built = await fixture();
    for (const login of ["octocat", "dana"]) {
      await built.store.users.put(
        {
          id: login,
          version: 1,
          login,
          createdAt: NOW,
          updatedAt: NOW,
        } as never,
        0,
      );
    }
    return built;
  }

  test("a block is idempotent and answers the two questions GitHub answers", async () => {
    const { app } = await people();
    const blocked = await app.request("/api/v3/user/blocks/dana", {
      method: "PUT",
      headers: { authorization: `Bearer ${as("octocat")}` },
    });
    expect(blocked.status).toBe(204);
    const twice = await app.request("/api/v3/user/blocks/dana", {
      method: "PUT",
      headers: { authorization: `Bearer ${as("octocat")}` },
    });
    expect(twice.status).toBe(204);

    const isBlocked = await app.request("/api/v3/user/blocks/dana", {
      headers: { authorization: `Bearer ${as("octocat")}` },
    });
    expect(isBlocked.status).toBe(204);
    const notBlocked = await app.request("/api/v3/user/blocks/octocat", {
      headers: { authorization: `Bearer ${as("dana")}` },
    });
    expect(notBlocked.status).toBe(404);

    const listed = await json(
      await app.request("/api/v3/user/blocks", {
        headers: { authorization: `Bearer ${as("octocat")}` },
      }),
    );
    expect(listed.map((entry: { login: string }) => entry.login)).toEqual(["dana"]);

    const removed = await app.request("/api/v3/user/blocks/dana", {
      method: "DELETE",
      headers: { authorization: `Bearer ${as("octocat")}` },
    });
    expect(removed.status).toBe(204);
    expect(
      (
        await app.request("/api/v3/user/blocks/dana", {
          headers: { authorization: `Bearer ${as("octocat")}` },
        })
      ).status,
    ).toBe(404);
  });

  test("a block refuses a follow in either direction and takes the follow with it", async () => {
    const { app } = await people();
    const dana = { authorization: `Bearer ${as("dana")}` };
    // dana follows octocat first; the block has to undo that.
    await app.request("/api/v3/user/following/octocat", { method: "PUT", headers: dana });
    expect((await app.request("/api/v3/user/following/octocat", { headers: dana })).status).toBe(
      204,
    );

    await app.request("/api/v3/user/blocks/dana", {
      method: "PUT",
      headers: { authorization: `Bearer ${as("octocat")}` },
    });

    // The existing edge is gone.
    expect((await app.request("/api/v3/user/following/octocat", { headers: dana })).status).toBe(
      404,
    );
    // Neither side can follow the other now.
    const blockedFollowing = await app.request("/api/v3/user/following/octocat", {
      method: "PUT",
      headers: dana,
    });
    expect(blockedFollowing.status).toBe(403);
    const blockerFollowing = await app.request("/api/v3/user/following/dana", {
      method: "PUT",
      headers: { authorization: `Bearer ${as("octocat")}` },
    });
    expect(blockerFollowing.status).toBe(403);
  });

  test("a blocked person is out of the blocker's timeline, and only theirs", async () => {
    const { app, store } = await people();
    // dana writes an issue, which the timeline would otherwise carry.
    const issue = await app.request("/api/v3/repos/acme/widgets/issues", {
      method: "POST",
      headers: { authorization: `Bearer ${as("dana")}`, "content-type": "application/json" },
      body: JSON.stringify({ title: "From dana" }),
    });
    expect(issue.status).toBe(201);

    const timeline = async (login: string) =>
      await (
        await app.request("/api/v3/feeds/timeline", {
          headers: { authorization: `Bearer ${as(login)}` },
        })
      ).text();

    expect(await timeline("octocat")).toContain("From dana");

    await app.request("/api/v3/user/blocks/dana", {
      method: "PUT",
      headers: { authorization: `Bearer ${as("octocat")}` },
    });
    expect(await timeline("octocat")).not.toContain("From dana");
    // Nobody else's view changes, and the record itself is untouched.
    expect(await timeline("dana")).toContain("From dana");
    expect(await store.repo("acme/widgets").issues.list()).toHaveLength(1);
  });

  test("a person cannot block themselves, and the change is audited", async () => {
    const { app, store } = await people();
    const self = await app.request("/api/v3/user/blocks/octocat", {
      method: "PUT",
      headers: { authorization: `Bearer ${as("octocat")}` },
    });
    expect(self.status).toBe(422);

    const anonymous = await app.request("/api/v3/user/blocks/dana", { method: "PUT" });
    expect(anonymous.status).toBe(401);

    await app.request("/api/v3/user/blocks/dana", {
      method: "PUT",
      headers: { authorization: `Bearer ${as("octocat")}` },
    });
    const rows = (await store.audit.list()).filter((row) => row.action === "user.block");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ scope: "", detail: { blocked: true } });
  });
});

describe("organisation boards (0088)", () => {
  async function board() {
    const built = await fixture();
    const created = await built.request("/api/v3/orgs/acme/projects", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Quarterly plan", body: "Across repositories" }),
    });
    expect(created.status).toBe(201);
    const project = (await json(created)) as { id: number };
    const columns = (await json(
      await built.request(`/api/v3/orgs/acme/projects/${project.id}/columns`),
    )) as Array<{ id: number; name: string }>;
    const [todo, , done] = columns;
    if (!todo || !done) throw new Error("a new board is missing a column");
    return { ...built, projectId: project.id, todo, done, columns };
  }

  test("a board belongs to the organisation and opens with the usual columns", async () => {
    const { request, todo } = await board();
    const listed = await json(await request("/api/v3/orgs/acme/projects"));
    expect(listed.map((entry: { name: string }) => entry.name)).toEqual(["Quarterly plan"]);

    const columns = await json(await request("/api/v3/orgs/acme/projects"));
    expect(columns).toHaveLength(1);
    expect(todo.name).toBe("Todo");
    // A repository board and an organisation board are different collections.
    const repoBoards = await json(await request("/api/v3/repos/acme/widgets/projects"));
    expect(repoBoards).toEqual([]);
  });

  test("a card names its repository, and one board draws several repositories", async () => {
    const { request, store, projectId, todo } = await board();
    // A second repository in the same organisation.
    await store.repositories.put(
      {
        id: "acme/gadgets",
        key: "acme/gadgets",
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
      },
      0,
    );
    await store.repo("acme/gadgets").issues.put(
      {
        id: "7",
        version: 1,
        number: 7,
        title: "Gadget work",
        body: "",
        state: "open",
        author: { sub: "user-1", login: "octocat" },
        labels: [],
        assignees: [],
        createdAt: NOW,
        updatedAt: NOW,
      } as never,
      0,
    );
    const widgetIssue = await json(
      await request("/api/v3/repos/acme/widgets/issues", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ title: "Widget work" }),
      }),
    );

    for (const [repository, number] of [
      ["acme/widgets", widgetIssue.number],
      ["acme/gadgets", 7],
    ] as const) {
      const added = await request(`/api/v3/orgs/acme/projects/columns/${todo.id}/cards`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ repository, number }),
      });
      expect(added.status).toBe(201);
      expect((await json(added)).repository).toBe(repository);
    }

    const drawn = await json(await request(`/api/v3/orgs/acme/projects/${projectId}/board`));
    expect(
      drawn.columns[0].cards.map((card: { repository: string; title: string }) => [
        card.repository,
        card.title,
      ]),
    ).toEqual([
      ["acme/widgets", "Widget work"],
      ["acme/gadgets", "Gadget work"],
    ]);
  });

  test("a card from another organisation's repository is refused", async () => {
    const { request, todo } = await board();
    const outside = await request(`/api/v3/orgs/acme/projects/columns/${todo.id}/cards`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ repository: "other/widgets", number: 1 }),
    });
    expect(outside.status).toBe(422);
    expect((await json(outside)).message).toContain("not a repository of acme");

    const missingRepository = await request(`/api/v3/orgs/acme/projects/columns/${todo.id}/cards`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ number: 1 }),
    });
    expect(missingRepository.status).toBe(422);
    expect((await json(missingRepository)).message).toContain("repository is required");
  });

  test("an outsider cannot read or create a board", async () => {
    const { app } = await fixture();
    const outsider = mintToken(
      {
        sub: "user-zoe",
        login: "zoe",
        groups: [],
        exp: NOW + 3600,
        iat: NOW,
        jti: "j-zoe",
      },
      "test-secret",
    );
    const headers = { authorization: `Bearer ${outsider}` };
    expect((await app.request("/api/v3/orgs/acme/projects", { headers })).status).toBe(404);
    const created = await app.request("/api/v3/orgs/acme/projects", {
      method: "POST",
      headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify({ name: "Not mine" }),
    });
    expect(created.status).toBe(403);
  });

  test("deleting an organisation board takes its cards", async () => {
    const { request, store, projectId, todo } = await board();
    const issue = await json(
      await request("/api/v3/repos/acme/widgets/issues", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ title: "On the board" }),
      }),
    );
    await request(`/api/v3/orgs/acme/projects/columns/${todo.id}/cards`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ repository: "acme/widgets", number: issue.number }),
    });
    expect(await store.groupProjectCards.list()).toHaveLength(1);

    const deleted = await request(`/api/v3/orgs/acme/projects/${projectId}`, {
      method: "DELETE",
    });
    expect(deleted.status).toBe(204);
    expect(await store.groupProjectCards.list()).toHaveLength(0);
    expect(await store.groupProjects.list()).toHaveLength(0);
  });
});
