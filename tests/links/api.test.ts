import { afterEach, describe, expect, test } from "bun:test";
import { createApiV3 } from "../../src/api/v3";
import type { ApiDeps } from "../../src/api/v3/helpers";
import type { EnrouteClient } from "../../src/enroute/api/client";
import { mintToken } from "../../src/enroute/hooks/token";
import { type SqlStore } from "../../src/store/sql-store";
import type { RepositoryMeta, Visibility } from "../../src/store/types";
import { NOW, cleanup, harness, issue, pull } from "./fixtures";

afterEach(cleanup);

describe("the references a record's text made, over the API (0071, 0090)", () => {
  function repositoryMeta(key: string, visibility: Visibility): RepositoryMeta {
    return {
      id: key,
      key,
      description: "",
      homepage: "",
      topics: [],
      visibility,
      private: visibility !== "public",
      archived: false,
      defaultBranch: "main",
      createdAt: NOW,
      updatedAt: NOW,
      createdBy: { sub: "user-1", login: "octocat" },
      version: 1,
    };
  }

  async function rest(): Promise<{
    api: ReturnType<typeof createApiV3>;
    store: SqlStore;
    token: string;
  }> {
    const store = await harness();
    const token = mintToken(
      {
        sub: "user-1",
        login: "octocat",
        groups: ["korrekt:acme:write"],
        exp: NOW + 3600,
        iat: NOW,
      },
      "secret",
    );
    const deps: ApiDeps = {
      enroute: {
        getRepository: async (key: string) => ({
          key,
          defaultBranch: "main",
          refs: [{ name: "refs/heads/main", objectId: "a".repeat(40) }],
        }),
      } as unknown as EnrouteClient,
      store,
      registry: {
        keys: () => ["acme/widgets"],
        has: (key: string) => key === "acme/widgets",
        ready: () => true,
        noteDeleted: () => {},
        noteCreated: () => {},
      } as never,
      publicUrl: "http://github.localhost",
      apiBaseUrl: "http://github.localhost/api/v3",
      ghesVersion: "3.13.0",
      tokenSecret: "secret",
      now: () => NOW,
    };
    return { api: createApiV3(deps), store, token };
  }

  test("answers the references the viewer may read, and omits the rest", async () => {
    const { api, store, token } = await rest();
    const repo = store.repo("acme/widgets");
    await repo.issues.put(issue(1, "blocks #2, see also other/repo#4"), 0);
    await repo.issues.put(issue(2, ""), 0);

    const response = await api.request(`/repos/acme/widgets/issues/1/links`, {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(response.status).toBe(200);
    // other/repo has no metadata, so it is closed until somebody says otherwise. The
    // reference is not answered at all, rather than answered with null metadata.
    expect(await response.json()).toEqual([
      { repository: "acme/widgets", number: 2, kind: "issue", title: "Issue 2", state: "open" },
    ]);
  });

  test("resolves a cross-repository reference the viewer may read", async () => {
    const { api, store, token } = await rest();
    const repo = store.repo("acme/widgets");
    await repo.issues.put(issue(1, "blocks #2, see also other/repo#4 and other/repo#5"), 0);
    await repo.issues.put(issue(2, ""), 0);
    await store.repositories.put(repositoryMeta("other/repo", "internal"), 0);
    await store.repo("other/repo").issues.put(issue(4, ""), 0);
    await store.repo("other/repo").pulls.put({ ...pull(5, ""), draft: true }, 0);

    const response = await api.request(`/repos/acme/widgets/issues/1/links`, {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual([
      { repository: "acme/widgets", number: 2, kind: "issue", title: "Issue 2", state: "open" },
      { repository: "other/repo", number: 4, kind: "issue", title: "Issue 4", state: "open" },
      {
        repository: "other/repo",
        number: 5,
        kind: "pull",
        title: "Pull 5",
        state: "open",
        draft: true,
      },
    ]);
  });

  test("does not answer a private target the viewer was not granted", async () => {
    const { api, store, token } = await rest();
    const repo = store.repo("acme/widgets");
    await repo.issues.put(issue(1, "blocks #2, see also other/repo#4"), 0);
    await repo.issues.put(issue(2, ""), 0);
    await store.repositories.put(repositoryMeta("other/repo", "private"), 0);
    await store.repo("other/repo").issues.put(issue(4, ""), 0);

    const response = await api.request(`/repos/acme/widgets/issues/1/links`, {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual([
      { repository: "acme/widgets", number: 2, kind: "issue", title: "Issue 2", state: "open" },
    ]);
  });

  test("resolves a private target the viewer was granted", async () => {
    const { api, store, token } = await rest();
    const repo = store.repo("acme/widgets");
    await repo.issues.put(issue(1, "blocks #2, see also other/repo#4"), 0);
    await repo.issues.put(issue(2, ""), 0);
    await store.repositories.put(repositoryMeta("other/repo", "private"), 0);
    await store.collaborators.put(
      {
        id: "other/repo:octocat",
        version: 1,
        repo: "other/repo",
        login: "octocat",
        permission: "read",
        createdAt: NOW,
        updatedAt: NOW,
      },
      0,
    );
    await store.repo("other/repo").issues.put(issue(4, ""), 0);

    const response = await api.request(`/repos/acme/widgets/issues/1/links`, {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual([
      { repository: "acme/widgets", number: 2, kind: "issue", title: "Issue 2", state: "open" },
      { repository: "other/repo", number: 4, kind: "issue", title: "Issue 4", state: "open" },
    ]);
  });

  test("a number that is not a record is a 404, not an empty list", async () => {
    const { api, token } = await rest();
    const response = await api.request(`/repos/acme/widgets/issues/9/links`, {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(response.status).toBe(404);
  });
});
