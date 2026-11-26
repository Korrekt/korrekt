import { describe, expect, test } from "bun:test";

import { fixture, installCleanup, json } from "./fixtures";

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
