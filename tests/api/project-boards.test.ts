import { describe, expect, test } from "bun:test";

import { fixture, installCleanup, json } from "./fixtures";

installCleanup();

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
