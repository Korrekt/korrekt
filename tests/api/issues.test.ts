import { describe, expect, test } from "bun:test";

import { mintToken } from "../../src/enroute/hooks/token";

import { NOW, fixture, installCleanup, json, sessionCookie } from "./fixtures";

installCleanup();

describe("issues", () => {
  test("creates, lists, comments on, labels and closes an issue", async () => {
    const { request, store } = await fixture();
    const base = "/api/v3/repos/acme/widgets";

    const label = await request(`${base}/labels`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "bug", color: "d73a4a" }),
    });
    expect(label.status).toBe(201);

    const created = await request(`${base}/issues`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        title: "Something is wrong",
        body: "It breaks.",
        labels: ["bug"],
        assignees: ["reviewer"],
      }),
    });
    expect(created.status).toBe(201);
    const issue = await json<{
      number: number;
      title: string;
      state: string;
      labels: Array<{ name: string }>;
      assignees: Array<{ login: string }>;
      comments: number;
    }>(created);
    expect(issue.number).toBe(1);
    expect(issue.title).toBe("Something is wrong");
    expect(issue.labels[0]?.name).toBe("bug");
    expect(issue.assignees[0]?.login).toBe("reviewer");

    const list = await request(`${base}/issues?state=all`);
    expect((await json<unknown[]>(list)).length).toBe(1);

    const comment = await request(`${base}/issues/1/comments`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ body: "I can reproduce." }),
    });
    expect(comment.status).toBe(201);

    const withComments = await request(`${base}/issues/1`);
    expect((await json<{ comments: number }>(withComments)).comments).toBe(1);

    const closed = await request(`${base}/issues/1`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ state: "closed" }),
    });
    const closedIssue = await json<{ state: string; closed_at: string | null }>(closed);
    expect(closedIssue.state).toBe("closed");
    expect(closedIssue.closed_at).not.toBeNull();

    expect(
      (await store.notifications.list()).some((notification) => notification.login === "reviewer"),
    ).toBe(true);
  });

  test("creates a milestone and assigns it to an issue", async () => {
    const { request } = await fixture();
    const base = "/api/v3/repos/acme/widgets";

    const milestone = await request(`${base}/milestones`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "v1" }),
    });
    expect(milestone.status).toBe(201);
    const createdMilestone = await json<{ number: number }>(milestone);

    const issue = await request(`${base}/issues`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "Planned", milestone: createdMilestone.number }),
    });
    const createdIssue = await json<{ milestone: { title: string } | null }>(issue);
    expect(createdIssue.milestone?.title).toBe("v1");
  });

  test("a read-only token cannot create an issue", async () => {
    const { app } = await fixture();
    const readToken = mintToken(
      {
        sub: "user-2",
        login: "reader",
        groups: ["korrekt:acme:read"],
        exp: NOW + 3600,
      },
      "test-secret",
    );

    const response = await app.request("/api/v3/repos/acme/widgets/issues", {
      method: "POST",
      headers: {
        authorization: `Bearer ${readToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ title: "Nope" }),
    });

    expect(response.status).toBe(403);
  });
});

describe("issue board filters", () => {
  test("filters by reporter, assignee and no assignee", async () => {
    const { request } = await fixture();
    const base = "/api/v3/repos/acme/widgets";

    await request(`${base}/issues`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "Mine", assignees: ["octocat"] }),
    });
    await request(`${base}/issues`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "Nobody's" }),
    });

    const mine = await json(await request(`${base}/issues?creator=octocat&assignee=octocat`));
    expect(mine.map((issue: { title: string }) => issue.title)).toEqual(["Mine"]);

    const unassigned = await json(await request(`${base}/issues?assignee=none`));
    expect(unassigned.map((issue: { title: string }) => issue.title)).toEqual(["Nobody's"]);

    const other = await json(await request(`${base}/issues?creator=hubot`));
    expect(other).toEqual([]);
  });

  test("sorts by comments when asked", async () => {
    const { request } = await fixture();
    const base = "/api/v3/repos/acme/widgets";

    const first = await json<{ number: number }>(
      await request(`${base}/issues`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ title: "Busy" }),
      }),
    );
    await request(`${base}/issues`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "Quiet" }),
    });
    await request(`${base}/issues/${first.number}/comments`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ body: "One" }),
    });

    const sorted = await json(await request(`${base}/issues?sort=comments&direction=desc`));
    expect(sorted[0].title).toBe("Busy");
  });
});

describe("milestones in the browser", () => {
  test("creates, lists, filters and closes a milestone", async () => {
    const { app } = await fixture();

    const cookie = await sessionCookie(app);

    const created = await app.request("/acme/widgets/milestones", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ title: "v1", description: "First", due_on: "" }).toString(),
      redirect: "manual",
    });
    expect(created.status).toBe(303);

    const page = await app.request("/acme/widgets/milestones", { headers: { cookie } });
    const markup = await page.text();
    expect(markup).toContain("v1");
    expect(markup).toContain("0% complete");

    const form = await app.request("/acme/widgets/issues/new", { headers: { cookie } });
    expect(await form.text()).toContain('<option value="1">v1</option>');

    const issue = await app.request("/acme/widgets/issues", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ title: "Planned work", milestone: "1" }).toString(),
      redirect: "manual",
    });
    expect(issue.status).toBe(303);

    const counted = await app.request("/acme/widgets/milestones", { headers: { cookie } });
    expect(await counted.text()).toContain("1 open, 0");

    const filtered = await app.request("/acme/widgets/issues?milestone=1", {
      headers: { cookie },
    });
    expect(await filtered.text()).toContain("Planned work");
    const other = await app.request("/acme/widgets/issues?milestone=2", { headers: { cookie } });
    expect(await other.text()).not.toContain("Planned work");

    const closed = await app.request("/acme/widgets/milestones/1/close", {
      method: "POST",
      headers: { cookie },
      redirect: "manual",
    });
    expect(closed.status).toBe(303);
    expect(
      await (await app.request("/acme/widgets/milestones", { headers: { cookie } })).text(),
    ).toContain("No open milestones");
    expect(
      await (
        await app.request("/acme/widgets/milestones?state=closed", { headers: { cookie } })
      ).text(),
    ).toContain("Reopen milestone");
  });
});
