import { describe, expect, test } from "bun:test";

import { fixture } from "./fixture";

// The schedule facts the record pane gained: priority, the two dates, the parent and the
// subtask count (0094, 0093). Split from the rest of the pane's suite to stay under the
// file budget.
describe("the record pane's schedule facts", () => {
  test("priority, both dates, the parent and the subtask progress are drawn", async () => {
    const { web, signedIn } = fixture({
      issue: {
        priority: "urgent",
        start_on: "2026-12-01",
        due_on: "2026-12-24",
        parent: 7,
      },
      subtasks: [
        {
          number: 2,
          repository: "acme/widgets",
          repository_url: "http://api.github.localhost/repos/acme/widgets",
          title: "Write the notes",
          state: "closed",
          priority: "low",
          due_on: "2026-12-10",
          html_url: "http://github.localhost/acme/widgets/issues/2",
        },
        {
          number: 3,
          repository: "acme/widgets",
          repository_url: "http://api.github.localhost/repos/acme/widgets",
          title: "Tag it",
          state: "open",
          priority: null,
          due_on: null,
          html_url: "http://github.localhost/acme/widgets/issues/3",
        },
      ],
    });
    const cookie = await signedIn();

    const page = await (
      await web.request("/acme/widgets/issues?selected=1", { headers: { cookie } })
    ).text();

    expect(page).toContain("<dt>Priority</dt>");
    expect(page).toContain("urgent");
    expect(page).toContain("2026-12-01");
    expect(page).toContain("2026-12-24");
    // The parent is a link to the record the relation names, not a bare number.
    expect(page).toContain('href="/acme/widgets/issues?selected=7"');
    // A subtask is a normal issue: the row counts the children and links to each.
    expect(page).toContain("1 of 2");
    expect(page).toContain("Write the notes");
    expect(page).toContain('href="/acme/widgets/issues?selected=3"');
  });

  test("an issue with nothing scheduled says so in words", async () => {
    const { web, signedIn } = fixture();
    const cookie = await signedIn();

    const page = await (
      await web.request("/acme/widgets/issues?selected=1", { headers: { cookie } })
    ).text();

    expect(page).toContain("no start or due date");
    expect(page).toContain('action="/acme/widgets/issues/1/priority"');
    expect(page).toContain('action="/acme/widgets/issues/1/dates"');
    expect(page).toContain('action="/acme/widgets/issues/1/parent"');
    expect(page).toContain('aria-label="Edit priority"');
  });

  test("the three pickers patch the record and come back to the pane", async () => {
    const { web, signedIn } = fixture();
    const cookie = await signedIn();

    const post = (path: string, body: Record<string, string>) =>
      web.request(`/acme/widgets/issues/1/${path}`, {
        method: "POST",
        headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ ...body, next: "/acme/widgets/issues?selected=1" }).toString(),
      });

    const priority = await post("priority", { priority: "high" });
    expect(priority.status).toBe(303);
    expect(priority.headers.get("location")).toBe("/acme/widgets/issues?selected=1");

    const dates = await post("dates", { start_on: "2026-12-01", due_on: "" });
    expect(dates.status).toBe(303);

    const parent = await post("parent", { number: "7" });
    expect(parent.status).toBe(303);

    const removed = await post("parent", { number: "" });
    expect(removed.status).toBe(303);
  });

  test("a field left empty is sent as null, not as an empty string", async () => {
    const issuePatches: Array<Record<string, unknown>> = [];
    const { web, signedIn } = fixture({ issuePatches });
    const cookie = await signedIn();

    await web.request("/acme/widgets/issues/1/dates", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ start_on: "", due_on: "2026-12-24" }).toString(),
    });
    await web.request("/acme/widgets/issues/1/parent", {
      method: "POST",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ number: "" }).toString(),
    });

    expect(issuePatches[0]).toEqual({ start_on: null, due_on: "2026-12-24" });
    expect(issuePatches[1]).toEqual({ parent: null });
  });
});

describe("the issue forms carry the new fields", () => {
  test("the new-issue form posts a priority, two dates and a parent", async () => {
    const { web, signedIn } = fixture();
    const cookie = await signedIn();

    const form = await (
      await web.request("/acme/widgets/issues/new", { headers: { cookie } })
    ).text();

    expect(form).toContain('name="priority"');
    expect(form).toContain('name="start_on"');
    expect(form).toContain('name="due_on"');
    expect(form).toContain('name="parent"');
  });

  test("the edit form opens on the values the issue holds", async () => {
    const { web, signedIn } = fixture({
      issue: { priority: "medium", start_on: "2026-12-01", due_on: "2026-12-24", parent: 7 },
    });
    const cookie = await signedIn();

    const page = await (
      await web.request("/acme/widgets/issues/1/edit", { headers: { cookie } })
    ).text();

    expect(page).toContain('<option value="medium" selected');
    expect(page).toContain('name="start_on" value="2026-12-01"');
    expect(page).toContain('name="due_on" value="2026-12-24"');
    expect(page).toContain('name="parent"');
    expect(page).toContain('value="7"');
  });
});
