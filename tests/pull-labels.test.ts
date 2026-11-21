import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createApp } from "../src/app";
import type { ApiDeps } from "../src/api/v3/helpers";
import type { EnrouteClient } from "../src/enroute/api/client";
import type { EnrouteRepository } from "../src/enroute/api/repository";
import { mintToken } from "../src/enroute/hooks/token";
import { createJsonlStore } from "../src/store/store";
import { createSessionService } from "../src/auth/session";
import type { PullRecord, RepositoryMeta } from "../src/store/types";

const NOW = 1_700_000_000;
const COMMIT = "a".repeat(40);
const PULL_NUMBER = 7;

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

async function json<T = any>(response: Response): Promise<T> {
  return (await response.json()) as T;
}

/** Only what the pull routes reach: refs, merge bases and diffs. */
function fakeEnroute(): EnrouteClient {
  const repositories = new Map<string, EnrouteRepository>([
    [
      "acme/widgets",
      {
        key: "acme/widgets",
        defaultBranch: "refs/heads/main",
        lastPush: NOW,
        objectFormat: "sha1",
      },
    ],
  ]);

  return {
    async getRepository(key: string) {
      const repo = repositories.get(key);
      if (!repo) throw new Error("no such repository");
      return repo;
    },
    async listRepositories() {
      return { repositories: [...repositories.values()], nextPageToken: "" };
    },
    async listAllRepositories() {
      return [...repositories.values()];
    },
    async listRefs() {
      return {
        refs: [
          { name: "refs/heads/main", objectId: COMMIT },
          { name: "refs/heads/feature", objectId: COMMIT },
        ],
        defaultBranch: "refs/heads/main",
      };
    },
    async isAncestor() {
      return true;
    },
    async findMergeBases() {
      return { baseCommitIds: [COMMIT], exhausted: false };
    },
    async diffCommit() {
      return { changes: [], truncated: false };
    },
    close() {},
  } as unknown as EnrouteClient;
}

async function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "korrekt-pull-labels-"));
  dirs.push(dir);

  const store = createJsonlStore({ dataDir: dir, lock: false });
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

  // Seeded directly: the pull's own creation route would need a head branch in Enroute,
  // and this test is about what happens to a pull that already exists.
  const pull: PullRecord = {
    id: String(PULL_NUMBER),
    version: 1,
    number: PULL_NUMBER,
    title: "Add a widget",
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
  };
  await store.repo("acme/widgets").pulls.put(pull, 0);

  const deps: ApiDeps = {
    enroute: fakeEnroute(),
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

  const base = "/api/v3/repos/acme/widgets";

  return { request, store, base };
}

describe("labels and assignees on a pull request", () => {
  test("adds, replaces and removes labels through the issue routes", async () => {
    const { request, store, base } = await fixture();

    const added = await request(`${base}/issues/${PULL_NUMBER}/labels`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ labels: ["bug", "triage"] }),
    });
    expect(added.status).toBe(200);
    const addedLabels = await json(added);
    expect(addedLabels.map((label: { name: string }) => label.name)).toEqual([
      "bug",
      "triage",
    ]);

    const pull = await request(`${base}/pulls/${PULL_NUMBER}`);
    expect(pull.status).toBe(200);
    const pullBody = await json(pull);
    expect(pullBody.labels.map((label: { name: string }) => label.name)).toEqual([
      "bug",
      "triage",
    ]);
    // Shaped like the issue endpoints' labels, so both halves of the API agree.
    expect(pullBody.labels[0]).toMatchObject({
      name: "bug",
      color: "ededed",
      default: false,
      description: null,
    });
    expect(typeof pullBody.labels[0].id).toBe("number");
    expect(pullBody.labels[0].url).toBe(
      "http://api.github.localhost/repos/acme/widgets/labels/bug",
    );

    // The same pull read back as an issue, which is how `gh issue view` reaches it.
    const issueView = await request(`${base}/issues/${PULL_NUMBER}`);
    expect(issueView.status).toBe(200);
    const issueBody = await json(issueView);
    expect(issueBody.labels.map((label: { name: string }) => label.name)).toEqual([
      "bug",
      "triage",
    ]);
    expect(issueBody.pull_request).toBeTruthy();
    expect(issueBody.state).toBe("open");

    const replaced = await request(`${base}/issues/${PULL_NUMBER}/labels`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ labels: ["enhancement", "bug"] }),
    });
    expect(replaced.status).toBe(200);
    expect((await json(replaced)).map((label: { name: string }) => label.name)).toEqual([
      "enhancement",
      "bug",
    ]);

    const removed = await request(`${base}/issues/${PULL_NUMBER}/labels/bug`, {
      method: "DELETE",
    });
    expect(removed.status).toBe(204);

    const after = await json(await request(`${base}/pulls/${PULL_NUMBER}`));
    expect(after.labels.map((label: { name: string }) => label.name)).toEqual([
      "enhancement",
    ]);

    // Every write went through the store's compare-and-set (D7).
    const stored = await store.repo("acme/widgets").pulls.get(String(PULL_NUMBER));
    expect(stored?.labels).toEqual(["enhancement"]);
    expect(stored?.version).toBeGreaterThan(1);
  });

  test("assigns and unassigns through the issue routes", async () => {
    const { request, store, base } = await fixture();

    const assigned = await request(`${base}/issues/${PULL_NUMBER}/assignees`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ assignees: ["octocat", "hubot"] }),
    });
    expect(assigned.status).toBe(200);
    const assignedBody = await json(assigned);
    expect(assignedBody.assignees.map((user: { login: string }) => user.login)).toEqual([
      "octocat",
      "hubot",
    ]);
    expect(assignedBody.pull_request).toBeTruthy();

    const pull = await json(await request(`${base}/pulls/${PULL_NUMBER}`));
    expect(pull.assignees.map((user: { login: string }) => user.login)).toEqual([
      "octocat",
      "hubot",
    ]);
    expect(pull.assignee.login).toBe("octocat");

    const unassigned = await request(`${base}/issues/${PULL_NUMBER}/assignees`, {
      method: "DELETE",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ assignees: ["octocat"] }),
    });
    expect(unassigned.status).toBe(200);
    expect(
      (await json(unassigned)).assignees.map((user: { login: string }) => user.login),
    ).toEqual(["hubot"]);

    const stored = await store.repo("acme/widgets").pulls.get(String(PULL_NUMBER));
    expect(stored?.assignees).toEqual(["hubot"]);
  });

  test("accepts labels and assignees on the pull edit route", async () => {
    const { request, base } = await fixture();

    const edited = await request(`${base}/pulls/${PULL_NUMBER}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "Add a widget, revised", labels: ["bug"], assignees: ["hubot"] }),
    });
    expect(edited.status).toBe(200);
    const body = await json(edited);
    expect(body.title).toBe("Add a widget, revised");
    expect(body.labels.map((label: { name: string }) => label.name)).toEqual(["bug"]);
    expect(body.assignees.map((user: { login: string }) => user.login)).toEqual(["hubot"]);
  });

  test("answers 404 for a number that is neither an issue nor a pull", async () => {
    const { request, base } = await fixture();

    const labels = await request(`${base}/issues/999/labels`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ labels: ["bug"] }),
    });
    expect(labels.status).toBe(404);

    const assignees = await request(`${base}/issues/999/assignees`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ assignees: ["octocat"] }),
    });
    expect(assignees.status).toBe(404);

    const view = await request(`${base}/issues/999`);
    expect(view.status).toBe(404);
  });
});
