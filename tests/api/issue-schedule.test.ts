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

describe("priority and dates on an issue", () => {
  test("creates an issue with a priority, both dates and a parent", async () => {
    const { request } = await fixture();
    const parent = await createIssue(request, { title: "The release" });

    const { status, issue } = await createIssue(request, {
      priority: "high",
      start_on: "2026-12-01",
      due_on: "2026-12-24",
      parent: parent.issue.number,
    });

    expect(status).toBe(201);
    expect(issue.priority).toBe("high");
    // Dates are dates: the answer is the day, not a midnight the reader has to interpret.
    expect(issue.start_on).toBe("2026-12-01");
    expect(issue.due_on).toBe("2026-12-24");
    expect(issue.parent).toBe(1);

    const read = await json<Issue>(await request(`${base}/issues/${issue.number}`));
    expect(read.priority).toBe("high");
    expect(read.parent).toBe(1);
  });

  test("an issue with no priority or dates answers null, not a word", async () => {
    const { request } = await fixture();
    const { issue } = await createIssue(request, {});

    expect(issue.priority).toBeNull();
    expect(issue.start_on).toBeNull();
    expect(issue.due_on).toBeNull();
    expect(issue.parent).toBeNull();
  });

  test("a patch clears each field, and the record keeps none of them", async () => {
    const { request } = await fixture();
    const { issue } = await createIssue(request, {
      priority: "urgent",
      start_on: "2026-12-01",
      due_on: "2026-12-24",
    });

    const cleared = await json<Issue>(
      await send(
        request,
        `${base}/issues/${issue.number}`,
        { priority: null, start_on: null, due_on: null },
        "PATCH",
      ),
    );
    expect(cleared.priority).toBeNull();
    expect(cleared.start_on).toBeNull();
    expect(cleared.due_on).toBeNull();
  });

  test("a start date after the due date is refused by name", async () => {
    const { request } = await fixture();
    const response = await send(request, `${base}/issues`, {
      title: "Backwards",
      start_on: "2026-12-24",
      due_on: "2026-12-01",
    });
    expect(response.status).toBe(422);
    expect((await json<{ message: string }>(response)).message).toContain(
      "start_on is after due_on",
    );
  });

  test("a patch that moves one end is checked against the other", async () => {
    const { request } = await fixture();
    const { issue } = await createIssue(request, {
      start_on: "2026-12-01",
      due_on: "2026-12-24",
    });

    const response = await send(
      request,
      `${base}/issues/${issue.number}`,
      { due_on: "2026-11-01" },
      "PATCH",
    );
    expect(response.status).toBe(422);
    expect((await json<{ message: string }>(response)).message).toContain(
      "start_on is after due_on",
    );
  });

  test("an unknown priority word and an impossible date are refused", async () => {
    const { request } = await fixture();
    const word = await send(request, `${base}/issues`, { title: "x", priority: "critical" });
    expect(word.status).toBe(422);
    expect((await json<{ message: string }>(word)).message).toBe(
      "priority must be one of low, medium, high, urgent.",
    );

    const day = await send(request, `${base}/issues`, { title: "x", due_on: "2026-02-31" });
    expect(day.status).toBe(422);
    expect((await json<{ message: string }>(day)).message).toContain("not a day that exists");
  });
});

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
});
