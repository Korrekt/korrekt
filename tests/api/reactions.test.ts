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
