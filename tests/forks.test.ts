import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { graphql } from "graphql";

import { createApp } from "../src/app";
import { createGraphQLSchema } from "../src/api/graphql/schema";
import { nodeId, type ApiDeps } from "../src/api/v3/helpers";
import type { EnrouteClient } from "../src/enroute/api/client";
import { createRepositoryRegistry } from "../src/enroute/api/registry";
import { EnrouteError } from "../src/enroute/grpc/status";
import { createPushTrigger } from "../src/ci/trigger";
import { mintToken } from "../src/enroute/hooks/token";
import { createSessionService } from "../src/auth/session";
import { createJsonlStore } from "../src/store/store";

const NOW = 1_700_000_000;
const TOKEN_SECRET = "forks-secret";
const BASE = "1".repeat(40);
const TOPIC = "2".repeat(40);
const FORK_HEAD = "3".repeat(40);

/** A pipeline in the shape every CI configuration has, so a run is possible at all. */
const CI = [
  "on: [pull_request, push]",
  "jobs:",
  "  build:",
  "    steps:",
  "      - run: bun test",
].join("\n");

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

async function json<T = any>(response: Response): Promise<T> {
  return (await response.json()) as T;
}

function tokenFor(login: string, groups: string[]): string {
  return mintToken(
    {
      sub: `user-${login}`,
      login,
      groups,
      exp: NOW + 3600,
      iat: NOW,
      jti: crypto.randomUUID(),
    },
    TOKEN_SECRET,
  );
}

function claimsFor(login: string, groups: string[]) {
  return { sub: `user-${login}`, login, groups, exp: NOW + 3600, iat: NOW };
}

/**
 * Enroute is a fake, but it keeps refs per repository key, which is the point: the head of a
 * pull request has to be resolved in the repository it names, and a fake that answered one
 * shared branch list could not tell a correct resolution from a wrong one.
 */
async function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "korrekt-forks-"));
  dirs.push(dir);

  const store = createJsonlStore({ dataDir: dir, lock: false });
  store.repositories.put(
    {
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
    },
    0,
  );

  const repositories = new Map<
    string,
    { key: string; defaultBranch: string; lastPush?: number; objectFormat: "sha1" }
  >([
    [
      "acme/widgets",
      { key: "acme/widgets", defaultBranch: "refs/heads/main", lastPush: NOW, objectFormat: "sha1" },
    ],
  ]);

  // Refs the branches were pushed to, addressed by repository: `owner/repo:refs/heads/x`.
  const branches = new Map<string, string>([
    ["acme/widgets:refs/heads/main", BASE],
    ["acme/widgets:refs/heads/topic", TOPIC],
    ["hubot/widgets:refs/heads/feature", FORK_HEAD],
  ]);

  const enroute = {
    async createRepository(input: { key: string; defaultBranch?: string }) {
      if (repositories.has(input.key)) {
        throw new EnrouteError(6, "repository already exists");
      }
      const repo = {
        key: input.key,
        defaultBranch: input.defaultBranch ?? "refs/heads/main",
        objectFormat: "sha1" as const,
      };
      repositories.set(input.key, repo);
      return repo;
    },
    async getRepository(key: string) {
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
    async deleteRepository(key: string) {
      repositories.delete(key);
    },
    async listRefs(key: string, prefixes?: string[]) {
      const refs = [...branches.entries()]
        .filter(([address]) => address.startsWith(`${key}:`))
        .map(([address, objectId]) => ({ name: address.slice(key.length + 1), objectId }))
        .filter((ref) => !prefixes || prefixes.some((prefix) => prefix === ref.name));
      return {
        refs,
        defaultBranch: repositories.get(key)?.defaultBranch ?? "refs/heads/main",
      };
    },
    async updateRefs(_key: string, updates: Array<{ refname: string }>) {
      return updates.map((update) => ({ refname: update.refname }));
    },
    async fetchFromRemote(input: { key: string; upstream: string; prefixes: string[] }) {
      // The fork is filled by fetching the parent (D46). This fake models no objects, so it
      // reports the refs Enroute would have landed for `acme/widgets` and nothing else; what
      // a copy does with them is what tests/fork-content.test.ts pins.
      if (!input.upstream.includes("acme/widgets")) return [];
      return [
        { ref: "refs/heads/main", status: "STATUS_UPDATED" as const },
        { ref: "refs/heads/topic", status: "STATUS_UPDATED" as const },
      ];
    },
    async isAncestor(_key: string, ancestor: string, descendant: string) {
      return ancestor === descendant;
    },
    async findMergeBases() {
      return { baseCommitIds: [BASE], exhausted: false };
    },
    async diffCommit() {
      return { changes: [], truncated: false };
    },
    // `.korrekt/ci.yml` lives on the commit, so a run is possible for any head here; the
    // cross-repository case has to be refused for a reason other than "no pipeline".
    async listTree(_key: string, id: string) {
      if (id.startsWith("tree:")) {
        return { entries: [{ path: "ci.yml", kind: "blob" as const, objectId: `blob:${id}` }] };
      }
      return { entries: [{ path: ".korrekt", kind: "tree" as const, objectId: `tree:${id}` }] };
    },
    async getObject() {
      return { header: { kind: "blob" as const }, data: new TextEncoder().encode(CI) };
    },
    async listCommits() {
      return { commits: [], nextPageToken: "" };
    },
    close() {},
  } as unknown as EnrouteClient;

  const registry = createRepositoryRegistry(enroute);
  await registry.refresh();

  const deps: ApiDeps = {
    enroute,
    store,
    registry,
    publicUrl: "http://github.localhost",
    apiBaseUrl: "http://api.github.localhost",
    ghesVersion: "3.13.0",
    tokenSecret: TOKEN_SECRET,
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
    authorize: { tokenSecret: TOKEN_SECRET },
    api: { deps, apiHost: "api.github.localhost", publicUrl: "http://github.localhost" },
    web: {
      deps,
      session,
      sessionSecret: "session-secret",
      devLogin: true,
      tokenSecret: TOKEN_SECRET,
      publicUrl: "http://github.localhost",
      now: () => NOW,
    },
  });

  const request = (path: string, init: RequestInit = {}, token?: string) =>
    app.request(path, {
      ...init,
      headers: {
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(init.headers as Record<string, string> | undefined),
      },
    });

  const forkWidgets = (token: string, body: Record<string, unknown> = {}) =>
    request(
      "/api/v3/repos/acme/widgets/forks",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      },
      token,
    );

  return { deps, store, request, registry, forkWidgets };
}

describe("forks", () => {
  test("records the parent and puts the fork under the caller", async () => {
    const { request, store, forkWidgets } = await fixture();
    const hubot = tokenFor("hubot", ["korrekt:hubot:write"]);

    const response = await forkWidgets(hubot);
    expect(response.status).toBe(201);
    const fork = await json(response);
    expect(fork.full_name).toBe("hubot/widgets");
    expect(fork.owner.login).toBe("hubot");
    expect(fork.fork).toBe(true);
    expect(fork.parent.full_name).toBe("acme/widgets");

    // The relationship is recorded on the fork, not on the parent: there is one place a
    // fork can be described, and it is the record of the fork itself.
    expect(store.repositories.get("hubot/widgets")?.forkOf).toBe("acme/widgets");
    expect(store.repositories.get("acme/widgets")?.forkOf).toBeUndefined();

    const mine = await request("/api/v3/users/hubot/repos", {}, hubot);
    expect((await json(mine)).map((repo: any) => repo.full_name)).toContain("hubot/widgets");
  });

  test("refuses a namespace the caller has no claim on", async () => {
    const { forkWidgets } = await fixture();
    // Write on their own login only: the org they name is not theirs to write.
    const hubot = tokenFor("hubot", ["korrekt:hubot:write"]);

    const response = await forkWidgets(hubot, { organization: "acme", name: "widgets-fork" });
    expect(response.status).toBe(403);
  });

  test("forks into a named organisation", async () => {
    const { forkWidgets } = await fixture();
    const hubot = tokenFor("hubot", ["korrekt:hubot:write", "korrekt:acme:write"]);

    const response = await forkWidgets(hubot, { organization: "acme", name: "widgets-fork" });
    expect(response.status).toBe(201);
    expect((await json(response)).full_name).toBe("acme/widgets-fork");
  });

  test("answers 404 when the repository being forked does not exist", async () => {
    const { request } = await fixture();
    const hubot = tokenFor("hubot", ["korrekt:hubot:write"]);

    const response = await request(
      "/api/v3/repos/acme/nope/forks",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      },
      hubot,
    );
    expect(response.status).toBe(404);
  });

  test("answers 422 with a legible message when the name is taken", async () => {
    const { forkWidgets } = await fixture();
    const hubot = tokenFor("hubot", ["korrekt:hubot:write"]);

    expect((await forkWidgets(hubot)).status).toBe(201);
    const second = await forkWidgets(hubot);
    expect(second.status).toBe(422);
    expect((await json(second)).message).toMatch(/already taken/i);
  });

  test("lists a recorded fork instead of an empty array", async () => {
    const { request, forkWidgets } = await fixture();
    const hubot = tokenFor("hubot", ["korrekt:hubot:write"]);

    const empty = await request("/api/v3/repos/acme/widgets/forks", {}, hubot);
    expect(await json(empty)).toEqual([]);

    expect((await forkWidgets(hubot)).status).toBe(201);
    const listed = await request("/api/v3/repos/acme/widgets/forks", {}, hubot);
    expect(listed.status).toBe(200);
    expect((await json(listed)).map((repo: any) => repo.full_name)).toEqual(["hubot/widgets"]);
  });

  test("resolves a pull request head that lives in another repository", async () => {
    const { request, store, forkWidgets } = await fixture();
    const hubot = tokenFor("hubot", ["korrekt:hubot:write"]);
    const octocat = tokenFor("octocat", ["korrekt:acme:write"]);
    expect((await forkWidgets(hubot)).status).toBe(201);

    const open = (head: string, title: string, token: string) =>
      request(
        "/api/v3/repos/acme/widgets/pulls",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ title, head, base: "main" }),
        },
        token,
      );

    // A branch in the repository itself still starts a run, which is what makes the next
    // assertion mean something: the pipeline exists and the trigger works here.
    expect((await open("topic", "Same repository", octocat)).status).toBe(201);
    expect(store.repo("acme/widgets").runs.list()).toHaveLength(1);

    const response = await open("hubot:feature", "From a fork", hubot);
    expect(response.status).toBe(201);
    const pull = await json(response);
    expect(pull.head.label).toBe("hubot:feature");
    expect(pull.head.ref).toBe("feature");
    expect(pull.head.sha).toBe(FORK_HEAD);
    expect(pull.head.repo.full_name).toBe("hubot/widgets");
    expect(pull.base.sha).toBe(BASE);

    const record = store.repo("acme/widgets").pulls.list().find((entry) => entry.number === pull.number);
    expect(record?.headRepo).toBe("hubot/widgets");
    expect(record?.headSha).toBe(FORK_HEAD);

    // Nothing runs the fork's pipeline: the head commit is not in this repository, and a
    // run here would report a check about code this repository cannot even read.
    expect(store.repo("acme/widgets").runs.list()).toHaveLength(1);

    // The branch is resolved in the fork's refs, not in the target's: a name that exists
    // only in the base repository (or not at all) is refused with the fork's name in it.
    const missing = await open("hubot:missing", "No such branch", hubot);
    expect(missing.status).toBe(422);
    expect((await json(missing)).message).toContain("hubot/widgets has no branch missing");

    const unknownOwner = await open("nobody:feature", "Nobody", hubot);
    expect(unknownOwner.status).toBe(422);

    const read = await request(`/api/v3/repos/acme/widgets/pulls/${pull.number}`, {}, octocat);
    const view = await json(read);
    expect(view.mergeable).toBe(false);
    expect(view.message ?? view.mergeable_state).toBeTruthy();
  });

  // A push lands in the fork, but the pull lives in the parent: without this the parent's
  // pull keeps pointing at the commit the branch no longer has.
  test("a push to a fork's head branch moves the parent's pull request", async () => {
    const { request, store, forkWidgets, deps } = await fixture();
    const hubot = tokenFor("hubot", ["korrekt:hubot:write"]);
    const octocat = tokenFor("octocat", ["korrekt:acme:write"]);
    expect((await forkWidgets(hubot)).status).toBe(201);

    const response = await request(
      "/api/v3/repos/acme/widgets/pulls",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ title: "From a fork", head: "hubot:feature", base: "main" }),
      },
      hubot,
    );
    expect(response.status).toBe(201);

    const moved = "4".repeat(40);
    await createPushTrigger(deps)({ repoKey: "hubot/widgets", ref: "refs/heads/feature", after: moved });

    const pull = store.repo("acme/widgets").pulls.list()[0]!;
    expect(pull.headSha).toBe(moved);
    // Still no run in the parent: a cross-repository head is refused, not run in the wrong
    // repository (docs/0006).
    expect(store.repo("acme/widgets").runs.list()).toHaveLength(0);
    expect(octocat).toBeDefined();
  });

  test("a fork grants no access on either side of the relationship", async () => {
    const { request, forkWidgets } = await fixture();
    const hubot = tokenFor("hubot", ["korrekt:hubot:write"]);
    const octocat = tokenFor("octocat", ["korrekt:acme:write"]);
    expect((await forkWidgets(hubot)).status).toBe(201);

    // Forking the parent is a read; it does not hand the caller the parent's write right.
    const parentPatch = await request(
      "/api/v3/repos/acme/widgets",
      { method: "PATCH", headers: { "content-type": "application/json" }, body: "{}" },
      hubot,
    );
    expect(parentPatch.status).toBe(403);

    // And the parent's owner has no rights on the fork.
    const forkPatch = await request(
      "/api/v3/repos/hubot/widgets",
      { method: "PATCH", headers: { "content-type": "application/json" }, body: "{}" },
      octocat,
    );
    expect(forkPatch.status).toBe(403);
  });

  test("reports the fork relationship over GraphQL, and opens a cross-repository pull", async () => {
    const { deps, forkWidgets } = await fixture();
    const hubot = tokenFor("hubot", ["korrekt:hubot:write"]);
    expect((await forkWidgets(hubot)).status).toBe(201);

    const schema = createGraphQLSchema();
    const run = async (source: string, login: string, groups: string[]) => {
      const result = await graphql({
        schema,
        source,
        contextValue: { deps, claims: claimsFor(login, groups) },
      });
      if (result.errors?.length) throw new Error(result.errors.map((error) => error.message).join("; "));
      return result.data as Record<string, any>;
    };

    const view = await run(
      `{ repository(owner: "hubot", name: "widgets") { isFork parent { nameWithOwner } } }`,
      "hubot",
      ["korrekt:hubot:write"],
    );
    expect(view.repository.isFork).toBe(true);
    expect(view.repository.parent.nameWithOwner).toBe("acme/widgets");

    const created = await run(
      `mutation {
        createPullRequest(input: {
          repositoryId: "${nodeId("Repository", "acme/widgets")}"
          baseRefName: "main"
          headRefName: "hubot:feature"
          title: "From a fork"
        }) {
          pullRequest {
            number
            headRefName
            isCrossRepository
            headRepository { nameWithOwner }
            headRepositoryOwner { login }
          }
        }
      }`,
      "hubot",
      ["korrekt:hubot:write"],
    );
    const pull = created.createPullRequest.pullRequest;
    expect(pull.headRefName).toBe("feature");
    expect(pull.isCrossRepository).toBe(true);
    expect(pull.headRepository.nameWithOwner).toBe("hubot/widgets");
    expect(pull.headRepositoryOwner.login).toBe("hubot");
  });
});
