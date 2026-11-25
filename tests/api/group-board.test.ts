import { describe, expect, test } from "bun:test";

import { mintToken } from "../../src/enroute/hooks/token";

import { COMMIT, NOW, fixture, installCleanup, json, sessionCookie } from "./fixtures";

installCleanup();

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
