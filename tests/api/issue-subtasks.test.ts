import { describe, expect, test } from "bun:test";

import type { PullRecord } from "../../src/store/types";

import { NOW, fixture, installCleanup, json } from "./fixtures";

installCleanup();

const base = "/api/v3/repos/acme/widgets";

type Request = Awaited<ReturnType<typeof fixture>>["request"];

const send = (request: Request, path: string, body: unknown, method = "POST") =>
  request(path, {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

type Issue = {
  number: number;
  priority: string | null;
  start_on: string | null;
  due_on: string | null;
  parent: number | null;
};

async function createIssue(
  request: Request,
  body: Record<string, unknown>,
): Promise<{ status: number; issue: Issue }> {
  const response = await send(request, `${base}/issues`, { title: "Work", ...body });
  return { status: response.status, issue: await json<Issue>(response) };
}

/** How many of a parent's children the relation names, and what the pane would say. */
async function subtaskCount(request: Request, parent: number): Promise<number> {
  return (await json<unknown[]>(await request(`${base}/issues/${parent}/subtasks`))).length;
}

describe("a subtask is a normal issue with a parent (0093)", () => {
  test("lists the direct children with what a list row needs", async () => {
    const { request } = await fixture();
    const parent = await createIssue(request, { title: "The release" });
    await createIssue(request, {
      title: "Write the notes",
      priority: "low",
      due_on: "2026-12-10",
      parent: parent.issue.number,
    });
    const second = await createIssue(request, {
      title: "Tag it",
      priority: "urgent",
      parent: parent.issue.number,
    });
    await send(request, `${base}/issues/${second.issue.number}`, { state: "closed" }, "PATCH");

    const subtasks = await json<
      Array<{ number: number; title: string; state: string; priority: string; due_on: string }>
    >(await request(`${base}/issues/${parent.issue.number}/subtasks`));

    expect(subtasks.map((row) => row.title)).toEqual(["Write the notes", "Tag it"]);
    expect(subtasks[0]?.priority).toBe("low");
    expect(subtasks[0]?.due_on).toBe("2026-12-10");
    expect(subtasks[1]?.state).toBe("closed");
    // The child is a normal issue: it is in the list the parent is in.
    const all = await json<Array<{ number: number }>>(await request(`${base}/issues?state=all`));
    expect(all.map((row) => row.number)).toEqual([1, 2, 3]);
  });

  test("an issue cannot be its own parent", async () => {
    const { request } = await fixture();
    const { issue } = await createIssue(request, {});
    const response = await send(
      request,
      `${base}/issues/${issue.number}`,
      { parent: issue.number },
      "PATCH",
    );
    expect(response.status).toBe(422);
    expect((await json<{ message: string }>(response)).message).toBe(
      "An issue cannot be its own parent.",
    );
  });

  test("a pull request is not a parent", async () => {
    const { request, store } = await fixture();
    const pull: PullRecord = {
      id: "5",
      version: 1,
      number: 5,
      title: "A pull",
      body: "",
      state: "open",
      draft: false,
      author: { sub: "user-1", login: "octocat" },
      headRef: "feature",
      headSha: "a".repeat(40),
      baseRef: "main",
      baseSha: "b".repeat(40),
      createdAt: NOW,
      updatedAt: NOW,
    };
    await store.repo("acme/widgets").pulls.put(pull, 0);

    const response = await send(request, `${base}/issues`, { title: "x", parent: 5 });
    expect(response.status).toBe(422);
    expect((await json<{ message: string }>(response)).message).toBe(
      "#5 is a pull request, not an issue.",
    );
  });

  test("a missing parent is refused by number", async () => {
    const { request } = await fixture();
    const response = await send(request, `${base}/issues`, { title: "x", parent: 42 });
    expect(response.status).toBe(422);
    expect((await json<{ message: string }>(response)).message).toBe(
      "Issue #42 does not exist in this repository.",
    );
  });

  test("a parent that is already a subtask is refused", async () => {
    const { request } = await fixture();
    const grandparent = await createIssue(request, {});
    const parent = await createIssue(request, { parent: grandparent.issue.number });

    const response = await send(request, `${base}/issues`, {
      title: "Too deep",
      parent: parent.issue.number,
    });
    expect(response.status).toBe(422);
    expect((await json<{ message: string }>(response)).message).toContain(
      "a subtask cannot have subtasks",
    );
  });

  test("a parent cannot become a child, because that would nest one level deeper", async () => {
    const { request } = await fixture();
    const parent = await createIssue(request, {});
    await createIssue(request, { parent: parent.issue.number });
    const other = await createIssue(request, {});

    const response = await send(
      request,
      `${base}/issues/${parent.issue.number}`,
      { parent: other.issue.number },
      "PATCH",
    );
    expect(response.status).toBe(422);
    expect((await json<{ message: string }>(response)).message).toContain(
      "an issue that is a parent cannot become one",
    );
  });

  test("a child's parent can be moved and removed, audited each time", async () => {
    const { request, store } = await fixture();
    const first = await createIssue(request, {});
    const second = await createIssue(request, {});
    const child = await createIssue(request, { parent: first.issue.number });

    const moved = await send(
      request,
      `${base}/issues/${child.issue.number}`,
      { parent: second.issue.number },
      "PATCH",
    );
    expect((await json<Issue>(moved)).parent).toBe(second.issue.number);
    expect(
      await json<unknown[]>(await request(`${base}/issues/${first.issue.number}/subtasks`)),
    ).toEqual([]);

    const removed = await send(
      request,
      `${base}/issues/${child.issue.number}`,
      { parent: null },
      "PATCH",
    );
    expect((await json<Issue>(removed)).parent).toBeNull();

    const audited = (await store.audit.list()).filter((row) => row.action === "issue.parent");
    expect(audited.map((row) => (row.detail as { added: boolean }).added)).toEqual([
      true,
      false,
      true,
      false,
    ]);
  });

  test("the subtask read is only for an issue that exists", async () => {
    const { request } = await fixture();
    expect((await request(`${base}/issues/99/subtasks`)).status).toBe(404);
  });

  test("deleting a child takes its row out of the parent's count", async () => {
    const { request, store } = await fixture();
    const parent = await createIssue(request, { title: "The release" });
    const child = await createIssue(request, { title: "Tag it", parent: parent.issue.number });
    await createIssue(request, { title: "Write the notes", parent: parent.issue.number });
    expect(await subtaskCount(request, parent.issue.number)).toBe(2);

    const deleted = await request(`${base}/issues/${child.issue.number}`, { method: "DELETE" });
    expect(deleted.status).toBe(204);

    expect(await subtaskCount(request, parent.issue.number)).toBe(1);
    // The row is gone, not merely unreadable: nothing is left naming the deleted number.
    const rows = await store.relations.touching("acme/widgets", parent.issue.number);
    expect(rows.map((row) => row.toNumber)).toEqual([3]);
  });

  test("deleting a parent leaves its children top-level, not deleted", async () => {
    const { request, store } = await fixture();
    const parent = await createIssue(request, { title: "The release" });
    const first = await createIssue(request, { title: "Tag it", parent: parent.issue.number });
    const second = await createIssue(request, {
      title: "Write the notes",
      parent: parent.issue.number,
    });

    const deleted = await request(`${base}/issues/${parent.issue.number}`, { method: "DELETE" });
    expect(deleted.status).toBe(204);

    // A subtask is work in its own right (0093): the children survive and stand alone.
    const children = await json<Issue[]>(await request(`${base}/issues?state=all`));
    expect(children.map((row) => row.number)).toEqual([first.issue.number, second.issue.number]);
    expect(
      await json<unknown[]>(await request(`${base}/issues/${first.issue.number}/subtasks`)),
    ).toEqual([]);
    expect(await store.relations.touching("acme/widgets", parent.issue.number)).toEqual([]);

    const read = await json<Issue>(await request(`${base}/issues/${second.issue.number}`));
    expect(read.parent).toBeNull();
  });

  test("the removal is audited as a parent row, beside the delete", async () => {
    const { request, store } = await fixture();
    const parent = await createIssue(request, { title: "The release" });
    const child = await createIssue(request, { title: "Tag it", parent: parent.issue.number });

    await request(`${base}/issues/${parent.issue.number}`, { method: "DELETE" });

    const audited = (await store.audit.list()).filter((row) => row.action === "issue.parent");
    expect(audited.at(-1)?.target).toBe(`acme/widgets#${child.issue.number}`);
    expect(audited.at(-1)?.detail).toEqual({
      parent: `acme/widgets#${parent.issue.number}`,
      child: `acme/widgets#${child.issue.number}`,
      added: false,
      deleted_issue: `acme/widgets#${parent.issue.number}`,
    });
  });
});
