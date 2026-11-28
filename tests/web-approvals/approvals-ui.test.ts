import { describe, expect, test } from "bun:test";

import type { ApprovalRuleApprover } from "../../src/policy/approval-rules";
import { fixture, form } from "./support";

describe("the approvals UI", () => {
  test("a pull row's draft marker survives the narrow layout, its byline does not", async () => {
    const { app, signedIn } = await fixture();
    const cookie = await signedIn("alice", ["korrekt:acme:read"]);
    const page = await (
      await app.request("/acme/widgets/pulls?selected=1", { headers: { cookie } })
    ).text();

    expect(page).toContain('class="muted console-bar__repo"');
    expect(page).toContain('class="console-foot__extra"');

    const row = page.slice(
      page.indexOf('class="crow"'),
      page.indexOf("</a>", page.indexOf('class="crow"')),
    );
    // `Draft` is the row's own state, so it lives outside the byline that a phone width
    // hides; the author and age live inside it.
    expect(row).toContain('class="pill pill--draft"');
    expect(row).toContain('class="crow-byline"');
    const byline = row.slice(row.indexOf('class="crow-byline"'));
    expect(byline).toContain("dana");
    expect(byline).not.toContain("Draft");
  });

  test("the merge box lists every requirement with its audience and counted approvals", async () => {
    const { app, signedIn, write, approve } = await fixture();
    await write(2, [
      {
        id: "src",
        pattern: "src/**",
        mode: "path",
        count: 1,
        approvers: [{ kind: "team", subject: "acme/frontend" }],
      },
      {
        id: "docs",
        pattern: "docs/**",
        mode: "path",
        count: 1,
        optional: true,
        approvers: [{ kind: "user", subject: "bob" }],
      },
    ]);
    await approve("src", "alice", "rule:src");

    const cookie = await signedIn("alice", ["korrekt:acme:read"]);
    // The pull has one rendering: the console's record pane carries the merge box.
    const response = await app.request("/acme/widgets/pulls?selected=1", { headers: { cookie } });
    expect(response.status).toBe(200);
    const page = await response.text();

    // The floor is unsatisfied: one distinct approver, two required.
    expect(page).toContain("2 approving reviews");
    expect(page).toContain("1 of 2 approvals");
    // Every requirement names who may satisfy it.
    expect(page).toContain("can approve: the Frontend team");
    expect(page).toContain("can approve: @bob");
    // And which approvals already count.
    expect(page).toContain("1 of 1 approval · @alice");
    // An optional rule is shown and does not block.
    expect(page).toContain("Optional");
    expect(page).toContain("does not block");
    // Blocking and optional requirements that are not met both say so in a word.
    expect(page).toContain("Unmet");

    const requirements = (page.match(/class="requirement( met)?"/g) ?? []).length;
    expect(requirements).toBe(3);
  });

  test("the record pane carries the merge, queue, reviewer and proposal controls", async () => {
    const { app, signedIn } = await fixture();
    const dana = await signedIn("dana", ["korrekt:acme:read"]);

    const page = await (
      await app.request("/acme/widgets/pulls?selected=1", { headers: { cookie: dana } })
    ).text();

    // Merge is separate from review: the pane keeps its three review endings, and the
    // merge gate below them is a few facts rows and one button.
    expect(page).toContain('value="APPROVE"');
    expect(page).toContain('value="REQUEST_CHANGES"');
    expect(page).toContain('action="/acme/widgets/pull/1/merge"');
    expect(page).toContain('name="merge_method" value="squash"');
    expect(page).toContain("Squash and merge");
    expect(page).toContain('action="/acme/widgets/pull/1/enqueue"');
    expect(page).toContain("Add to merge queue");
    expect(page).toContain('action="/acme/widgets/pull/1/state"');
    expect(page).toContain("Close pull request");
    // Requesting a review opens from beside the reviewer list it changes.
    expect(page).toContain('action="/acme/widgets/pull/1/reviewers"');
    expect(page).toContain('name="reviewers"');
    // Marking draft or ready is the proposal's control, and it is the author's.
    expect(page).toContain('action="/repos/acme/widgets/proposals/1"');
    expect(page).toContain("Mark ready for review");
    // Every one of them returns to this pane rather than to the record's retired page.
    expect(page).toContain('name="return_to" value="/acme/widgets/pulls?selected=1"');
  });

  test("a queued pull offers the way out of the queue, and it comes back to the pane", async () => {
    const { app, signedIn } = await fixture({ queued: true });
    const cookie = await signedIn("octocat", ["korrekt:acme:write"]);

    const page = await (
      await app.request("/acme/widgets/pulls?selected=1", { headers: { cookie } })
    ).text();
    expect(page).toContain('action="/acme/widgets/pull/1/dequeue"');
    expect(page).toContain("Remove from queue");
    expect(page).toContain('name="return_to" value="/acme/widgets/pulls?selected=1"');
    // While it is queued there is nothing to enqueue, so that form is not offered.
    expect(page).not.toContain('action="/acme/widgets/pull/1/enqueue"');

    const removed = await app.request("/acme/widgets/pull/1/dequeue", {
      ...form({ next: "/acme/widgets/pulls?selected=1" }),
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
    });
    expect(removed.status).toBe(303);
    expect(removed.headers.get("location")).toBe("/acme/widgets/pulls?selected=1");
  });

  test("the capacity selector appears only when the viewer may approve as more than one", async () => {
    const { app, signedIn, write } = await fixture();
    await write(0, [
      {
        id: "frontend",
        pattern: "src/**",
        mode: "path",
        count: 1,
        label: "Frontend",
        approvers: [{ kind: "team", subject: "acme/frontend" }],
      },
      {
        id: "lead",
        pattern: "src/**",
        mode: "path",
        count: 1,
        // Two rules may derive the same label (0031); the select still has to tell them
        // apart, which is why the option carries the path when the labels collide.
        label: "Frontend",
        approvers: [{ kind: "user", subject: "alice" }],
      },
      {
        id: "backend",
        pattern: "src/**",
        mode: "path",
        count: 1,
        label: "Backend",
        approvers: [{ kind: "user", subject: "bob" }],
      },
    ]);

    const alice = await signedIn("alice", ["korrekt:acme:read"]);
    const multi = await (
      await app.request("/acme/widgets/pulls?selected=1", { headers: { cookie: alice } })
    ).text();
    expect(multi).toContain('name="capacity"');
    expect(multi).toContain("<select");
    expect(multi).toContain('<option value="rule:frontend">Frontend (src/**)</option>');
    expect(multi).toContain('<option value="rule:lead">Frontend (src/**)</option>');
    // Not eligible for the backend rule, so it is not offered.
    expect(multi).not.toContain('<option value="rule:backend">');

    const bob = await signedIn("bob", ["korrekt:acme:read"]);
    const single = await (
      await app.request("/acme/widgets/pulls?selected=1", { headers: { cookie: bob } })
    ).text();
    // Eligible for exactly one rule: no choice to present, so the value is implied.
    expect(single).not.toContain('<select class="select" name="capacity">');
    expect(single).toContain('name="capacity" value="rule:backend"');
  });

  test("the rules editor refuses an invalid rule in the API's words and keeps the input", async () => {
    const { app, signedIn, approvalRules } = await fixture();
    const cookie = await signedIn("octocat", ["korrekt:acme:write"]);

    const response = await app.request("/repos/acme/widgets/approval-rules", {
      ...form({
        intent: "add",
        floor: "0",
        carried: "[]",
        pattern: "src/**",
        mode: "path",
        count: "0",
        label: "",
        approvers: "@dana",
      }),
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
    });

    expect(response.status).toBe(422);
    const page = await response.text();
    expect(page).toContain("A rule needs at least one approval, at most 10.");
    // The typed rule comes back with the refusal, instead of an empty form.
    expect(page).toContain('value="src/**"');
    // Nothing was written.
    expect(await approvalRules.loadRules("acme/widgets")).toEqual([]);
  });

  test("a valid rule is saved and comes back on the page", async () => {
    const { app, signedIn, approvalRules } = await fixture();
    const cookie = await signedIn("octocat", ["korrekt:acme:admin"]);

    const saved = await app.request("/repos/acme/widgets/approval-rules", {
      ...form({
        intent: "add",
        floor: "1",
        carried: "[]",
        pattern: "src/**",
        mode: "path",
        count: "2",
        label: "Frontend",
        approvers: "@alice, acme/frontend",
      }),
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
    });
    expect(saved.status).toBe(303);
    expect(saved.headers.get("location")).toBe("/acme/widgets/settings/approvals?status=saved");

    const rules = await approvalRules.loadRules("acme/widgets");
    expect(rules.find((rule) => rule.mode === "floor")?.count).toBe(1);
    const rule = rules.find((candidate) => candidate.mode === "path");
    expect(rule?.label).toBe("Frontend");
    expect(rule?.approvers).toEqual([
      { kind: "user", subject: "alice" },
      { kind: "team", subject: "acme/frontend" },
    ] as ApprovalRuleApprover[]);

    const page = await (
      await app.request("/acme/widgets/settings/approvals?status=saved", {
        headers: { cookie },
      })
    ).text();
    expect(page).toContain("Approval rules saved.");
    expect(page).toContain("Frontend");
  });
});
