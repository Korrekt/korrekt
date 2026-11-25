import { describe, expect, test } from "bun:test";

import { fixture, installCleanup, json } from "./fixtures";

installCleanup();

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
